const express = require('express');
const bodyParser = require('body-parser');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
const compression = require('compression');
const { createRateLimiter, createSecurityHeaders, createRequestSizeGuard, createUploadBandwidthGuard } = require('./traffic-protection');
const { optimizeImageBuffer, createOptimizedUploadMiddleware, responsiveArtworkPath } = require('./image-optimizer');
const { I18n, middleware: localeMiddleware, catalog: localizeCatalog, orderView: localizeOrder, translations: normalizeTranslations, withLocale } = require('./localization');
const commerceCore = require('./commerce-core');
const crmCore = require('./crm-core');
const contactCore = require('./contact-core');
const googleCalendar = require('./google-calendar');
const ticketPricing = require('./public/ticket-pricing-core');
const seatHolds = require('./ticket-seat-holds');
const stripeState = require('./stripe-reconciliation');
const { createPaymentDelivery } = require('./payment-email');
const { DEFAULT_STUDIO_CONFIG } = require('./studio-config');
const configuredInventoryHoldMinutes = Number(process.env.ARTY_INVENTORY_HOLD_MINUTES);
const inventoryHoldDuration = (Number.isFinite(configuredInventoryHoldMinutes) && configuredInventoryHoldMinutes > 0 && configuredInventoryHoldMinutes <= 1440 ? configuredInventoryHoldMinutes : 30) * 60000;
const eventLifecycle = require('./event-lifecycle');
const salesReporting = require('./sales-reporting');
const adminAlerts = require('./admin-alerts-core');
const orderCancellation = require('./order-cancellation');
const marketingCore = require('./marketing-core');
const { installStorefrontPages, eventPlace, withProductTutorials } = require('./storefront-pages');
const productStorefront = require('./public/product-storefront');
const productOptions = require('./product-options');
const {resolveProductConfiguration}=require('./product-configuration');
const projects=require('./crm-projects');
const about = require('./about-page');
const privacyConsent = require('./privacy-consent');
const metaConversions = require('./meta-conversions');
const legal = require('./legal-register');
const agreements = require('./agreement-documents');
const legalRoutes = require('./legal-routes');
const { withCatalogCopy } = require('./catalog-copy');
const { VERIFIED_ADMIN_EMAILS, canPromoteAdmin, isFullAdmin, adminEmails, migrateOwner, ownerRenameNeedsLink } = require('./admin-identity');
const departmentMail=require('./crm-department-mail');
const { ownsMailbox, revokeAccountAccess, verifyMailbox, staffGrantFor } = require('./account-ownership');
const { createDatabase } = require('./database-write');
const marketingOptIn = require('./marketing-opt-in');
const { ensureState: ensureTutorialState, makeIndex: makeTutorialIndex, suppressLegacyPlayback } = require('./tutorial-catalog');
const { installTutorialRoutes } = require('./tutorial-routes');
const crmStandalone = require('./crm-standalone');
const crmCommerce=require('./crm-commerce-operations');
const crmAccess = require('./crm-access');
const crmAudit = require('./crm-audit');
const { createCheckout: createQuoteCheckout, isMatchingQuoteIntent } = require('./crm-quote-checkout');
const { paymentMode:crmPaymentMode,eventModeMatches:crmEventModeMatches }=require('./crm-payment-policy');

const app = express();
const PORT = process.env.PORT || 3000;

// Render terminates TLS in front of the app. Trust exactly one proxy hop so
// per-IP abuse controls use the visitor address instead of Render's proxy.
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(createSecurityHeaders());

// Stop a single client from generating an unbounded number of responses.
// These limits are intentionally generous for normal browsing.
app.use(createRateLimiter({ windowMs: 5 * 60 * 1000, max: 1200, scope: 'site' }));

// Most public requests should never carry multi-megabyte bodies. The few
// Studio / image / payment routes that legitimately can are explicitly allowed.
app.use(createRequestSizeGuard({
  defaultMaxBytes: 2 * 1024 * 1024,
  largeMaxBytes: 30 * 1024 * 1024,
  routeLimits: [{pattern:/^\/api\/admin\/crm\/sales\/records\/[a-f0-9-]{36}\/attachments\/?$/i,maxBytes:3*1024*1024}],
  largeRoutes: ['/api/stripe/webhook', '/api/event-requests', '/api/admin/product-images', '/api/admin/tutorials/thumbnail', '/api/orders', '/api/checkout/agreement', '/api/checkout/agreement/pdf']
}));

// Compress HTML, CSS, JavaScript, JSON and other text responses before Render
// sends them over the public internet.
app.use(compression({ threshold: 1024 }));

// Stripe webhooks need the raw body for signature verification. Keep this BEFORE json parsing.
app.post('/api/stripe/webhook', bodyParser.raw({ type: 'application/json', limit: '25mb' }), handleStripeWebhook);

// API and high-risk write endpoints get tighter per-IP limits. Stripe is
// registered above and therefore is not affected by the generic API limiter.
app.use('/api', createRateLimiter({ windowMs: 5 * 60 * 1000, max: 500, scope: 'api' }));
app.use(['/api/users/login', '/api/users/register', '/api/users/google', '/api/users/forgot-password', '/api/users/reset-password', '/api/crm/login'],
  createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, scope: 'auth' }));
app.use('/api/contact', createRateLimiter({ windowMs: 10 * 60 * 1000, max: 10, scope: 'contact' }));
app.use('/api/event-requests', createRateLimiter({ windowMs: 30 * 60 * 1000, max: 10, scope: 'event-request' }));
app.use('/api/orders', createRateLimiter({ windowMs: 10 * 60 * 1000, max: 30, scope: 'orders' }));

// Custom products can include preview images, so keep the parser ceiling while
// the Content-Length guard above rejects oversized bodies on ordinary routes.
app.use(bodyParser.json({ limit: '25mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '25mb' }));

const PUBLIC_DIR = path.join(__dirname, 'public');

// The bundled homepage currently contains several multi-megabyte PNG files.
// Apply the same egress protection and lazy WebP conversion to those assets,
// otherwise a bot could repeatedly request them even if /uploads is protected.
app.use(createUploadBandwidthGuard({
  directory: PUBLIC_DIR,
  requestWindowMs: 60 * 1000,
  maxRequests: Math.max(120, parseInt(process.env.ARTY_PUBLIC_ASSET_REQUESTS_PER_MINUTE || '300', 10) || 300),
  byteWindowMs: 60 * 60 * 1000,
  maxBytes: Math.max(50, parseInt(process.env.ARTY_PUBLIC_ASSET_MB_PER_HOUR || '150', 10) || 150) * 1024 * 1024,
  dailyWindowMs: 24 * 60 * 60 * 1000,
  maxDailyBytes: Math.max(150, parseInt(process.env.ARTY_PUBLIC_ASSET_MB_PER_DAY || '400', 10) || 400) * 1024 * 1024
}));
app.use(createOptimizedUploadMiddleware({
  directory: PUBLIC_DIR,
  cacheControl: 'public, max-age=3600, stale-while-revalidate=604800'
}));

// Public assets are revalidated/cached instead of being downloaded on every
// navigation. index.html itself remains short-lived so deploys appear quickly.
app.use('/api/crm', localeMiddleware);
crmStandalone.install(app, { readDb:readDB, writeDb:writeDB, getSession, issue:createToken, hash:hashToken, passwordLogin,
  publicUrl:normalizePublicUrl, supportMessages });
installStorefrontPages(app, { readDB, getPublicKits, getPublicEvents, publicEventView, getTutorialIndex });
app.use(express.static(PUBLIC_DIR, {
  etag: true,
  lastModified: true,
  maxAge: '1h',
  setHeaders(res, filePath) {
    if (path.basename(filePath).toLowerCase() === 'index.html') {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=604800');
    }
  }
}));
app.use('/api', localeMiddleware);
require('./app-server').installExtensionRoutes(app);
const crmQuotePayments = createQuoteCheckout({
  readDb:readDB, writeDb:writeDB, stripeReady:isStripeEnabled, stripeEnvironment, stripeRequest,
  publicUrl:normalizePublicUrl, buildOrderItems, reserveInventory:recoverOrderReservations, cancelOrder:setCheckoutCancelled, contract:buildSalesQuoteContract,
});
require('./crm-sales-routes').install(app, { readDb:readDB, mutateDb:mutateDB, adminOnly, resolveSession, quotePayments:crmQuotePayments, customerAuth:auth });

// ========== DATABASE STORAGE ==========
// Render's regular filesystem is ephemeral, so use a persistent disk path in production.
// In Render, create a Persistent Disk and set ARTY_DATA_DIR to the disk mount path, for example /var/data.
const DEFAULT_DB = {
  adminEmails: [...VERIFIED_ADMIN_EMAILS],
  adminAccessGrants: [],
  googleClientId: '',
  categories: [],
  kits: [],
  events: [],
  teamActivities: [],
  eventOptions: [],
  bundles: [],
  users: [],
  orders: [],
  bookings: [],
  eventRequests: [],
  sessions: [],
  passwordResetTokens: [],
  discounts: [],
  refunds: [],
  supportRequests: [],
  inventoryMovements: [],
  bundleDealRules: [],
  productTemplates: [],
  counters: { eventId: 0 },
  announcement: {
    enabled: true,
    message: 'Livraison gratuite pour toute commande de 75 $ et plus'
  }
};

const APP_DATA_DIR = path.join(__dirname, 'data');
const RENDER_RECOMMENDED_DATA_DIR = '/var/data';

function canUseExistingDir(dirPath) {
  try {
    if (!fs.existsSync(dirPath)) return false;
    const stat = fs.statSync(dirPath);
    if (!stat.isDirectory()) return false;
    const testFile = path.join(dirPath, `.arty-write-test-${process.pid}-${Date.now()}`);
    fs.writeFileSync(testFile, 'ok');
    fs.unlinkSync(testFile);
    return true;
  } catch {
    return false;
  }
}

function resolveDataDir() {
  if (process.env.ARTY_DB_PATH) return path.dirname(path.resolve(process.env.ARTY_DB_PATH));
  if (process.env.ARTY_DATA_DIR) return process.env.ARTY_DATA_DIR;
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (process.env.RENDER_DISK_PATH) return process.env.RENDER_DISK_PATH;

  // Extra safety: if the Render disk was mounted at /var/data but the env var was forgotten, use it automatically.
  if (process.env.RENDER && canUseExistingDir(RENDER_RECOMMENDED_DATA_DIR)) return RENDER_RECOMMENDED_DATA_DIR;

  return APP_DATA_DIR;
}

const DATA_DIR = path.resolve(resolveDataDir());
const DB_PATH = path.resolve(process.env.ARTY_DB_PATH || path.join(DATA_DIR, 'db.json'));
const DB_DIR = path.dirname(DB_PATH);
const DB_BACKUP_PATH = `${DB_PATH}.bak`;
const PRODUCT_UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

// Product images live beside the persistent JSON database so they survive deployments on Render.
// Protect the expensive image path before touching disk. A single IP can browse
// normally, but cannot continuously download hundreds of megabytes to inflate
// the Render bandwidth bill.
app.use('/uploads', createUploadBandwidthGuard({
  directory: PRODUCT_UPLOADS_DIR,
  responsivePath: responsiveArtworkPath,
  requestWindowMs: 60 * 1000,
  maxRequests: Math.max(60, parseInt(process.env.ARTY_UPLOAD_REQUESTS_PER_MINUTE || '180', 10) || 180),
  byteWindowMs: 60 * 60 * 1000,
  maxBytes: Math.max(25, parseInt(process.env.ARTY_UPLOAD_MB_PER_HOUR || '100', 10) || 100) * 1024 * 1024,
  dailyWindowMs: 24 * 60 * 60 * 1000,
  maxDailyBytes: Math.max(100, parseInt(process.env.ARTY_UPLOAD_MB_PER_DAY || '250', 10) || 250) * 1024 * 1024
}));

// Existing JPG/PNG/AVIF uploads are lazily converted once to a smaller WebP
// derivative. Their public URL does not change, so existing products/events
// benefit without a database migration.
app.use('/uploads', createOptimizedUploadMiddleware({ directory: PRODUCT_UPLOADS_DIR, responsiveArtwork:true }));

// Upload filenames are content-versioned with a random suffix, so a one-year
// immutable cache is safe and prevents repeat egress for returning visitors/CDNs.
app.use('/uploads', express.static(PRODUCT_UPLOADS_DIR, {
  fallthrough: true,
  etag: true,
  lastModified: true,
  maxAge: '365d',
  immutable: true,
  setHeaders(res) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Vary', 'Accept');
  }
}));

function isLikelyPersistentPath() {
  return DB_DIR === RENDER_RECOMMENDED_DATA_DIR || DB_DIR.startsWith(`${RENDER_RECOMMENDED_DATA_DIR}/`);
}

function ensureDBDir() {
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
}

function getStorageHealth() {
  const usingConfiguredPath = Boolean(process.env.ARTY_DB_PATH || process.env.ARTY_DATA_DIR || process.env.DATA_DIR || process.env.RENDER_DISK_PATH);
  const usingRender = Boolean(process.env.RENDER);
  const persistentPath = isLikelyPersistentPath();
  const safeOnRender = !usingRender || persistentPath;
  return {
    ok: safeOnRender,
    environment: usingRender ? 'render' : 'local',
    dbPath: DB_PATH,
    dataDir: DATA_DIR,
    backupPath: DB_BACKUP_PATH,
    dbExists: fs.existsSync(DB_PATH),
    backupExists: fs.existsSync(DB_BACKUP_PATH),
    usingConfiguredPath,
    usingRenderRecommendedDiskPath: persistentPath,
    warning: safeOnRender ? '' : 'Render is using an ephemeral app folder. Accounts will disappear after redeploy unless you attach a Persistent Disk at /var/data or set ARTY_DATA_DIR to the disk mount path.'
  };
}

function getCollectionCountsSafe() {
  try {
    if (!fs.existsSync(DB_PATH)) return {};
    const db = normalizeDB(safeReadJSON(DB_PATH));
    return {
      users: db.users.length,
      adminAccessGrants: (db.adminAccessGrants || []).length,
      kits: db.kits.length,
      categories: db.categories.length,
      events: db.events.length,
      bookings: db.bookings.length,
      eventRequests: db.eventRequests.length,
      orders: db.orders.length,
      bundles: db.bundles.length,
      sessions: db.sessions.length,
      passwordResetTokens: db.passwordResetTokens.length,
      discounts: db.discounts.length,
      refunds: db.refunds.length,
      supportRequests: (db.supportRequests||[]).length,
      inventoryMovements: db.inventoryMovements.length,
      bundleDealRules: (db.bundleDealRules||[]).length,
      productTemplates: (db.productTemplates||[]).length
    };
  } catch (err) {
    return { error: err.message };
  }
}

function normalizeDB(db = {}) {
  return ensureTutorialState({
    ...DEFAULT_DB,
    ...db,
    adminEmails: adminEmails(db),
    adminAccessGrants: Array.isArray(db.adminAccessGrants) ? db.adminAccessGrants.map(grant => ({
      ...grant,
      email:String(grant.email || '').trim().toLowerCase(),
      permissions:Array.isArray(grant.permissions) ? [...new Set(grant.permissions.map(String))] : [],
      active:grant.active !== false
    })).filter(grant => grant.email) : [],
    categories: Array.isArray(db.categories) ? db.categories : [],
    kits: Array.isArray(db.kits) ? db.kits.map(({ tags, badges, difficulty, ...kit }) => kit) : [],
    events: Array.isArray(db.events) ? db.events : [],
    teamActivities: Array.isArray(db.teamActivities) ? db.teamActivities : [],
    eventOptions: Array.isArray(db.eventOptions) ? db.eventOptions : [],
    bundles: Array.isArray(db.bundles) ? db.bundles : [],
    users: Array.isArray(db.users) ? db.users : [],
    orders: Array.isArray(db.orders) ? db.orders : [],
    bookings: Array.isArray(db.bookings) ? db.bookings : [],
    eventRequests: Array.isArray(db.eventRequests) ? db.eventRequests : [],
    sessions: Array.isArray(db.sessions) ? db.sessions : [],
    passwordResetTokens: Array.isArray(db.passwordResetTokens) ? db.passwordResetTokens : [],
    discounts: Array.isArray(db.discounts) ? db.discounts : [],
    refunds: Array.isArray(db.refunds) ? db.refunds : [],
    supportRequests: Array.isArray(db.supportRequests) ? db.supportRequests : [],
    inventoryMovements: Array.isArray(db.inventoryMovements) ? db.inventoryMovements : [],
    bundleDealRules: Array.isArray(db.bundleDealRules) ? db.bundleDealRules : [],
    productTemplates: Array.isArray(db.productTemplates) ? db.productTemplates : [],
    productOptionsVersion: Math.max(productOptions.VERSION, Number(db.productOptionsVersion) || 0),
    counters: db.counters && typeof db.counters === 'object'
      ? { ...db.counters, eventId: Math.max(0, Number(db.counters.eventId) || 0) }
      : { eventId: 0 },
    announcement: db.announcement && typeof db.announcement === 'object'
      ? {
          enabled: db.announcement.enabled === true,
          message: String(db.announcement.message || '').replace(/\s+/g, ' ').trim().slice(0, 180),
          translations: normalizeTranslations(db.announcement.translations)
        }
      : { ...DEFAULT_DB.announcement }
  });
}

function safeReadJSON(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function newEventUid() {
  return `EVT-${crypto.randomBytes(10).toString('hex').toUpperCase()}`;
}
function maxReferencedEventId(db) {
  const values = [];
  for (const event of (db.events || [])) values.push(Number(event.id) || 0);
  for (const booking of (db.bookings || [])) values.push(Number(booking.eventId) || 0);
  for (const order of (db.orders || [])) {
    for (const item of (order.items || [])) if (item?.type === 'event-ticket') values.push(Number(item.eventId) || 0);
  }
  return values.length ? Math.max(...values, 0) : 0;
}
function ensureEventIdentityState(db) {
  let changed = false;
  db.counters = db.counters && typeof db.counters === 'object' ? db.counters : {};
  const maxSeen = maxReferencedEventId(db);
  const currentCounter = Math.max(0, Number(db.counters.eventId) || 0);
  if (currentCounter < maxSeen) { db.counters.eventId = maxSeen; changed = true; }
  else db.counters.eventId = currentCounter;
  for (const event of (db.events || [])) {
    if (!event.uid) { event.uid = newEventUid(); changed = true; }
  }
  return changed;
}
function nextEventId(db) {
  ensureEventIdentityState(db);
  db.counters.eventId = Math.max(Number(db.counters.eventId) || 0, maxReferencedEventId(db)) + 1;
  return db.counters.eventId;
}
function bookingBelongsToEvent(booking, event) {
  if (!booking || !event || Number(booking.eventId) !== Number(event.id)) return false;
  if (booking.eventUid && event.uid) return String(booking.eventUid) === String(event.uid);
  const eventCreatedAt = Date.parse(event.createdAt || '');
  const bookedAt = Date.parse(booking.bookedAt || '');
  // Legacy records only had numeric event IDs. A booking cannot legitimately predate
  // the event it belongs to, so this safely rejects bookings from deleted/reused IDs.
  if (Number.isFinite(eventCreatedAt) && Number.isFinite(bookedAt) && bookedAt < eventCreatedAt - 1000) return false;
  return true;
}
function findEventForBooking(db, booking) {
  const event = (db.events || []).find(item => Number(item.id) === Number(booking?.eventId));
  return bookingBelongsToEvent(booking, event) ? event : null;
}

let tutorialSnapshot;
function getTutorialIndex() {
  const stat = fs.statSync(DB_PATH, { bigint: true, throwIfNoEntry: false });
  const key = stat && [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  if (!key || tutorialSnapshot?.key !== key) {
    const { tutorials, tutorialOptions, removedLegacyTutorials, kits, marketingConfig } = readDB();
    tutorialSnapshot = { key, index: makeTutorialIndex({ tutorials, tutorialOptions, removedLegacyTutorials, kits, marketingConfig }) };
  }
  return tutorialSnapshot.index;
}


const database = createDatabase({
  file: DB_PATH,
  backup: DB_BACKUP_PATH,
  normalize: normalizeDB,
  onWrite: () => { tutorialSnapshot = undefined; }
});
function readDB() { return database.read(); }
function writeDB(data) { return database.write(data); }
function mutateDB(update) { return database.mutate(update); }

function initializeDB() {
  ensureDBDir();

  if (fs.existsSync(DB_PATH)) {
    let db;
    try {
      db = readDB();
    } catch (err) {
      console.error('DB file is unreadable. Trying backup...', err.message);
      if (fs.existsSync(DB_BACKUP_PATH)) {
        productOptions.backupBeforeMigration(DB_BACKUP_PATH);
        const backup = normalizeDB(safeReadJSON(DB_BACKUP_PATH));
        ensureEventIdentityState(backup);
        database.replace(backup, { preserveBackup: true });
        return;
      }
      throw err;
    }
    productOptions.backupBeforeMigration(DB_PATH);
    ensureEventIdentityState(db);
    let catalogChanges;
    try {
      catalogChanges = require('./kit-catalog-20261216').migrate(db, DB_PATH, process.env.RENDER_SERVICE_ID);
    } catch (error) {
      console.warn('Kit catalog 20261216 skipped', error.message);
    }
    writeDB(db);
    if (catalogChanges) console.info('Kit catalog 20261216 saved', JSON.stringify(catalogChanges));
    return;
  }

  if (fs.existsSync(DB_BACKUP_PATH)) {
    productOptions.backupBeforeMigration(DB_BACKUP_PATH);
    const backup = normalizeDB(safeReadJSON(DB_BACKUP_PATH));
    ensureEventIdentityState(backup);
    console.warn('Primary database is missing. Recovering the existing backup.');
    database.replace(backup,{preserveBackup:true});
    return;
  }

  // First deploy on a new persistent disk: seed from the app's bundled data/db.json if it exists.
  const bundledSeedPath = path.join(APP_DATA_DIR, 'db.json');
  if (fs.existsSync(bundledSeedPath) && bundledSeedPath !== DB_PATH) {
    try {
      const seeded = normalizeDB(safeReadJSON(bundledSeedPath));
      ensureEventIdentityState(seeded);
      database.replace(seeded);
      console.log(`Arty DB seeded from ${bundledSeedPath}`);
      return;
    } catch (err) {
      throw new Error('Could not seed DB from bundled data', { cause: err });
    }
  }

  database.replace({ ...DEFAULT_DB });
}

initializeDB();
const deliverPaymentEmail = createPaymentDelivery(mutateDB);
const storageHealth = getStorageHealth();
console.log(`Arty DB path: ${DB_PATH}`);
console.log(`Arty storage status: ${storageHealth.ok ? 'persistent/safe' : 'ephemeral/not safe'}`);
if (storageHealth.warning) console.error(storageHealth.warning);

const SESSION_TTL_DAYS = parseInt(process.env.ARTY_SESSION_TTL_DAYS || '30', 10);
const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function cleanExpiredSessions(db) {
  const now = Date.now();
  const before = (db.sessions || []).length;
  db.sessions = (db.sessions || []).filter(s => !s.expiresAt || new Date(s.expiresAt).getTime() > now);
  return db.sessions.length !== before;
}

const ADMIN_PERMISSION_KEYS = ['dashboard','crm_dashboard','customers','leads','crm_manager','crm_purchase_history','crm_exports','account_management','products','inventory','promotions','orders','support','support_technical','support_billing','events','public_events','categories','marketing','settings'];

function normalizeStaffPermissions(value) {
  const allowed = new Set(ADMIN_PERMISSION_KEYS);
  return [...new Set((Array.isArray(value) ? value : []).map(item => String(item || '').trim()).filter(item => allowed.has(item)))];
}
function effectiveAccountRole(db, user) {
  if (!user) return 'user';
  if (isFullAdmin(db, user)) return 'admin';
  if (staffGrantFor(db, user)) return 'staff';
  return 'user';
}
function effectiveAccountPermissions(db, user) {
  const role = effectiveAccountRole(db, user);
  if (role === 'admin') return [...ADMIN_PERMISSION_KEYS];
  if (role !== 'staff') return [];
  return normalizeStaffPermissions(staffGrantFor(db, user)?.permissions);
}
function syncUserAccessRole(db, user) {
  if (!user) return 'user';
  const role = effectiveAccountRole(db, user);
  if (user.role !== 'admin') user.role = role;
  return role;
}
function adminPermissionRequirement(req) {
  const path = String(req.route?.path || req.path || '').toLowerCase().replace(/^\/api\/admin\/?/,'');
  const method = String(req.method || 'GET').toUpperCase();
  if (path.startsWith('access-grants')) return '__owner';
  if (path.startsWith('crm/customers') && (path.endsWith('/disable') || path.endsWith('/password-reset') || path.endsWith('/resend-welcome'))) return 'account_management';
  if (path.startsWith('crm/customers')) return 'customers';
  if (path.startsWith('crm/leads')) return 'leads';
  if (path.startsWith('crm/sales')) return 'leads';
  if (path.startsWith('crm')) return 'crm_dashboard';
  if (/^event-requests\/[^/]+\/(payment-link|quote-preview|resend-quote)$/.test(path)) return ['events','leads'];
  if (/^event-requests\/[^/]+\/refund$/.test(path)) return 'events';
  if (path === 'notifications' || path === 'notifications/seen') return ['dashboard','orders','support','support_technical','support_billing','leads','events'];
  if (path === 'website-overview') return 'dashboard';
  if (path === 'stats' || path === 'analytics') return '__owner';
  if (path === 'storage') return 'settings';
  if (path.startsWith('kits/') && path.endsWith('/inventory')) return 'inventory';
  if (path === 'home-favorite-kits') return ['settings','products'];
  if (path === 'kits' || path.startsWith('kits/') || path.startsWith('product-images') || path.startsWith('product-templates') || path.startsWith('bundles') || path.startsWith('studio-config')) {
    if (method === 'GET' && (path === 'kits' || path.startsWith('kits?'))) return ['products','inventory','promotions'];
    return 'products';
  }
  if (path === 'inventory' || path.startsWith('inventory/')) return 'inventory';
  if (path.startsWith('discounts') || path.startsWith('bundle-deals')) return 'promotions';
  if (path.startsWith('orders') || path.startsWith('refunds')) return 'orders';
  if (path.startsWith('support-requests') || path.startsWith('support/')) return departmentMail.permissions;
  if (path.startsWith('events') || path.startsWith('bookings') || path.startsWith('tickets')) return ['public_events','events'];
  if (path.startsWith('event-requests') || path.startsWith('event-options')) return 'events';
  if (path.startsWith('categories')) return method === 'GET' ? ['categories','products','promotions'] : 'categories';
  if (path.startsWith('marketing-config')) return 'marketing';
  if (path.startsWith('announcement') || path.startsWith('commerce-config') || path.startsWith('site-content/')) return 'settings';
  return '__owner';
}
function sessionHasAdminPermission(session, requirement) {
  if (session?.role === 'admin') return true;
  if (session?.role !== 'staff' || requirement === '__owner') return false;
  const owned = new Set(Array.isArray(session.permissions) ? session.permissions : []);
  if (Array.isArray(requirement)) return requirement.some(permission => owned.has(permission));
  return owned.has(requirement);
}
function sessionHasCrmManagerAccess(session) {
  return session?.role === 'admin' || (session?.role === 'staff' && Array.isArray(session.permissions) && session.permissions.includes('crm_manager'));
}
function sessionCanAccessCrmCustomer(db, session, email) {
  if (sessionHasCrmManagerAccess(session)) return true;
  if (session?.role !== 'staff') return false;
  const key=String(email||'').trim().toLowerCase(),actor=String(session.email||'').trim().toLowerCase();
  const customer=crmCore.buildCustomerIndex(db).find(item=>String(item.email||'').trim().toLowerCase()===key);
  return Boolean(customer&&(customer.owners||[]).some(owner=>String(owner||'').trim().toLowerCase()===actor));
}
function fullAdminOnly(req, res, next) {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error:I18n.t('Non authentifié') });
  if (s.role !== 'admin') return res.status(403).json({ error:I18n.t('Accès propriétaire requis') });
  req.session = s;
  next();
}
function createStaffInviteToken(grant) {
  const token = crypto.randomBytes(32).toString('hex');
  grant.inviteTokenHash = hashToken(token);
  grant.inviteExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  grant.invitedAt = new Date().toISOString();
  return token;
}
function publicStaffGrant(db, grant) {
  const user = (db.users || []).find(item => String(item.email || '').trim().toLowerCase() === String(grant.email || '').trim().toLowerCase());
  return {
    id:grant.id,
    email:grant.email,
    name:grant.name || user?.name || '',
    permissions:normalizeStaffPermissions(grant.permissions),
    crmTeamId:crmAccess.normalizeTeamId(grant.crmTeamId) || '',
    active:grant.active !== false,
    createdAt:grant.createdAt || '',
    updatedAt:grant.updatedAt || '',
    invitedAt:grant.invitedAt || '',
    acceptedAt:grant.acceptedAt || '',
    emailVerifiedAt:grant.emailVerifiedAt || '',
    accountExists:Boolean(user),
    accountRole:user ? effectiveAccountRole(db,user) : 'pending'
  };
}

function createToken(db, user, audience) {
  const token = crypto.randomBytes(32).toString('hex');
  cleanExpiredSessions(db);
  db.sessions.push({
    tokenHash: hashToken(token),
    userId: user.id,
    email: user.email,
    role: user.role || 'user',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + (audience === 'crm' ? 8 * 60 * 60 * 1000 : SESSION_TTL_MS)).toISOString(),
    ...(audience && { audience }),
  });
  return token;
}

function resolveSession(db, session) {
  if (!session || (session.expiresAt && !(Date.parse(session.expiresAt) > Date.now()))) return null;
  if(session.audience==='crm'&&session.parentSessionHash){
    const parent=(db.sessions||[]).find(item=>item.tokenHash===session.parentSessionHash&&item.audience!=='crm'&&item.userId===session.userId);
    if(!parent||(parent.expiresAt&&!(Date.parse(parent.expiresAt)>Date.now())))return null;
  }
  const user = (db.users || []).find(item => item.id === session.userId);
  if (!user || user.accountDisabledAt) return null;
  return { ...session, name:user.name, email:user.email, role:effectiveAccountRole(db,user), permissions:effectiveAccountPermissions(db,user) };
}

function getSession(req) {
  const fromCookie = !req.get('authorization') && crmStandalone.sessionToken(req);
  const token = fromCookie || req.get('authorization')?.replace('Bearer ', '');
  if (!token) return null;
  const db = readDB();
  const tokenHash = hashToken(token);
  const session = (db.sessions || []).find(item => item.tokenHash === tokenHash && (item.audience === 'crm') === Boolean(fromCookie));
  return resolveSession(db, session);
}

function auth(req, res, next) {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error: I18n.t('Non authentifié') });
  req.session = s;
  next();
}
function adminOnly(req, res, next) {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error: I18n.t('Non authentifié') });
  if (!['admin','staff'].includes(s.role)) return res.status(403).json({ error:I18n.t('Accès admin requis') });
  const requirement = adminPermissionRequirement(req);
  if (!sessionHasAdminPermission(s, requirement)) return res.status(403).json({ error:I18n.t('Vous n’avez pas la permission pour cette section') });
  req.session = s;
  next();
}
function optionalAuth(req, res, next) {
  const s = getSession(req);
  if (s) req.session = s;
  next();
}
function getConfiguredGoogleClientId(db) {
  return String(process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENTID || db?.googleClientId || '').trim();
}
function verifyGoogleToken(idToken) {
  return new Promise((resolve, reject) => {
    const expectedClientId = getConfiguredGoogleClientId(readDB());
    if (!expectedClientId) return reject(new Error(I18n.t('Google Client ID non configuré')));
    https.get(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`, resp => {
      let data = '';
      resp.on('data', c => data += c);
      resp.on('end', () => {
        try {
          const i = JSON.parse(data);
          if (i.error) return reject(new Error(i.error_description || i.error));
          if (i.aud !== expectedClientId) return reject(new Error(I18n.t('Client ID Google invalide pour ce site')));
          if (String(i.email_verified) !== 'true') return reject(new Error(I18n.t('Courriel Google non vérifié')));
          const email = String(i.email || '').trim().toLowerCase();
          if (!validEmail(email) || !i.sub) return reject(new Error(I18n.t('Identité Google invalide')));
          if (!['accounts.google.com','https://accounts.google.com'].includes(i.iss) || !(Number(i.exp) > Date.now() / 1000)) return reject(new Error(I18n.t('Identité Google invalide')));
          resolve({ email, sub:String(i.sub), authoritative:email.endsWith('@gmail.com') || Boolean(i.hd), hostedDomain:String(i.hd||'').toLowerCase(), clientId:expectedClientId, name:i.name||email.split('@')[0], picture:i.picture||'' });
        } catch(e){ reject(e); }
      });
    }).on('error', reject);
  });
}

// ========== PUBLIC ==========
function publicSiteAnnouncement(db) {
  const configured=db.announcement || DEFAULT_DB.announcement;
  if (!/^Livraison gratuite (?:pour toute commande de \d+(?:[,.]\d{1,2})? \$ et plus|dès \d+(?:[,.]\d{1,2})? \$)[.!]?$/i.test(configured.message)) return configured;
  const threshold=productStorefront.shippingOffer(commerceCore.normalizeCommerceConfig(db.commerceConfig));
  if (!configured.enabled || !threshold) return {enabled:false,message:''};
  const messageFor=language=>withLocale(language,()=>productStorefront.formatShippingOffer(threshold,I18n.t,I18n.currency));
  return {enabled:true,message:messageFor('fr'),translations:{en:{message:messageFor('en')}}};
}
app.get('/api/config', (req, res) => {
  const db = readDB();
  const googleClientId = getConfiguredGoogleClientId(db);
  res.json({
    googleClientId,
    googleConfigured: Boolean(googleClientId),
    paymentProvider: process.env.PAYMENT_PROVIDER || 'not_connected',
    stripeMode: process.env.STRIPE_MODE || (String(process.env.STRIPE_SECRET_KEY || '').startsWith('sk_live_') ? 'live' : 'test'),
    stripePublishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
    stripeConfigured: Boolean(process.env.STRIPE_PUBLISHABLE_KEY && process.env.STRIPE_SECRET_KEY),
    ticketPaymentsConfigured: isTicketPaymentEnabled(),
    emailConfigured: transactionalEmailIsConfigured(),
    ticketEmailConfigured: ticketEmailIsConfigured(),
    marketingSignup: marketingSignupDisclosure(),
    publishedLegal: ['privacy','sales'].filter(key=>legal.activeVersion(db,key)),
    announcement: publicSiteAnnouncement(db),
    commerce: commerceCore.normalizeCommerceConfig(db.commerceConfig)
  });
});
app.get('/api/announcement', (req, res) => res.json(publicSiteAnnouncement(readDB())));
app.get('/api/storage-health', (req, res) => res.json({ ...getStorageHealth(), collectionCounts: getCollectionCountsSafe() }));
app.get('/api/kits', (req, res) => res.json(getPublicKits(readDB())));
app.get('/api/kits/:id', (req, res) => { const db = readDB(); const k = getPublicKits(db).find(k => k.id === parseInt(req.params.id)); k ? res.json(withProductTutorials(k,getTutorialIndex())) : res.status(404).json({ error: I18n.t('Non trouvé') }); });
app.get('/api/categories', (req, res) => res.json(readDB().categories || []));
function publicEventView(event, config) {
  const max=Math.max(0,parseInt(event.maxSpots)||0),booked=Math.max(0,parseInt(event.bookedSpots)||0),remaining=Math.max(0,max-booked);
  const {maxSpots,bookedSpots,showMaxCapacity,...publicEvent}=event;
  const end=eventLifecycle.eventEndMs(event);
  const place = eventPlace(event);
  const address = place?.address;
  const location = address
    ? [place.name === address.streetAddress ? '' : place.name, address.streetAddress, address.addressLocality, address.addressRegion + ' ' + address.postalCode].filter(Boolean).join(', ')
    : event.location;
  const publicPath = marketingCore.pathFor('event', marketingCore.entitySlug(config, 'event', event));
  return {...publicEvent,location,publicPath,endsAt:Number.isFinite(end)?new Date(end).toISOString():'',remainingSpots:remaining,bookingLimit:Math.min(10,remaining),soldOut:remaining<=0};
}
function getPublicEvents(db) {
  const config = marketingCore.normalizeMarketingConfig(db.marketingConfig);
  return (db.events || [])
    .filter(event => eventLifecycle.eventCanAcceptBookings(event))
    .sort((a,b) => new Date((a.date || '') + 'T' + (a.time || '00:00')) - new Date((b.date || '') + 'T' + (b.time || '00:00')))
    .map(event => publicEventView(event, config));
}
app.get('/api/events', async (req, res) => {
  await reconcileExpiredEventSeatHolds();
  res.json(getPublicEvents(readDB()));
});
require('./event-options')(app, {readDB,writeDB,adminOnly,I18n});
app.get('/api/team-activities', (req, res) => res.json(readDB().teamActivities || []));
app.get('/api/bundles', (req, res) => res.json(readDB().bundles || []));
app.get('/api/bundles/:id', (req, res) => { const b = (readDB().bundles||[]).find(b=>b.id===parseInt(req.params.id)); b ? res.json(b) : res.status(404).json({error:I18n.t('Non trouvé')}); });

// ========== AUTH ==========
function normalizeAccountAddress(raw = {}, existing = {}) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    line1: String(value.line1 ?? existing.line1 ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
    city: String(value.city ?? existing.city ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
    province: String(value.province ?? existing.province ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
    postal: String(value.postal ?? existing.postal ?? '').replace(/\s+/g, ' ').trim().slice(0, 20),
    country: String(value.country ?? existing.country ?? 'Canada').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Canada'
  };
}
function publicUserAccount(user, db = null) {
  const sourceDb = db || readDB();
  const role = effectiveAccountRole(sourceDb, user);
  return {
    id: user.id,
    locale: I18n.normalize(user.locale),
    name: user.name,
    email: user.email,
    role,
    permissions: effectiveAccountPermissions(sourceDb, user),
    picture: user.picture || '',
    provider: user.provider || 'local',
    emailVerified: ownsMailbox(user),
    googleLinked: Boolean(user.googleSubject),
    linkedProviders: Array.isArray(user.linkedProviders) ? user.linkedProviders : [user.provider || 'local'],
    phone: String(user.phone || ''),
    defaultAddress: normalizeAccountAddress(user.defaultAddress),
    createdAt: user.createdAt || '',
    lastLoginAt: user.lastLoginAt || ''
  };
}
function cleanExpiredPasswordResets(db) {
  const now = Date.now();
  db.passwordResetTokens = (db.passwordResetTokens || []).filter(item => !item.usedAt && new Date(item.expiresAt || 0).getTime() > now);
}
function nextUserId(db) {
  return Math.max(Date.now(), ...db.users.map(user => Number(user.id) || 0)) + 1;
}

app.post('/api/users/register', async (req, res) => {
  try {
    let db = readDB();
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const confirmPassword = req.body.confirmPassword === undefined ? password : String(req.body.confirmPassword || '');
    if (!name || !email || !password || !confirmPassword) return res.status(400).json({ error: I18n.t('Tous les champs sont requis') });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: I18n.t('Courriel invalide') });
    if (password.length < 6) return res.status(400).json({ error: I18n.t('Mot de passe: 6+ caractères') });
    if (password !== confirmPassword) return res.status(400).json({ error: I18n.t('Les mots de passe ne correspondent pas') });
    db.users = db.users || [];
    if (db.users.find(u => String(u.email || '').toLowerCase() === email)) return res.status(400).json({ error: I18n.t('Courriel déjà utilisé') });
    const hashed = await bcrypt.hash(password, 10);
    db = readDB();
    if (db.users.some(user => String(user.email || '').toLowerCase() === email)) return res.status(400).json({ error: I18n.t('Courriel déjà utilisé') });
    const user = { locale:req.locale, id: nextUserId(db), name, email, password: hashed, role: 'user', provider: 'local', linkedProviders:['local'], picture: '', phone: '', defaultAddress: normalizeAccountAddress(), createdAt: new Date().toISOString() };
    syncUserAccessRole(db, user);
    db.users.push(user);
    const subscribed = marketingOptIn.record(db, email, marketingOptIn.capture(req.body, marketingSignupDisclosure(), 'registration', req.locale, name, user.id));
    const token = createToken(db, user);
    writeDB(db);
    const emailResult = await sendAccountWelcomeEmail(user, '', subscribed);
    res.json({ success: true, token, user: publicUserAccount(user), emailStatus:emailResult.status });
  } catch (err) { console.error(err); res.status(500).json({ error: I18n.t('Erreur serveur') }); }
});


async function passwordLogin(input) {
  const email = String(input?.email || '').trim().toLowerCase();
  const password = String(input?.password || '');
  const checked = readDB().users.find(user => String(user.email || '').toLowerCase() === email);
  if (!checked?.password || !(await bcrypt.compare(password, checked.password))) return null;
  const db = readDB();
  const user = db.users.find(item => item.id === checked.id && item.email === checked.email);
  if (!user || user.password !== checked.password) return null;
  return { db, user, actor:{ name:user.name, email:user.email, role:effectiveAccountRole(db,user), permissions:effectiveAccountPermissions(db,user) } };
}

app.post('/api/users/login', async (req, res) => {
  const invalid = () => res.status(401).json({ error: I18n.t('Courriel ou mot de passe invalide') });
  try {
    const credentials = await passwordLogin(req.body);
    if (!credentials) return invalid();
    const { db, user } = credentials;
    if (user.accountDisabledAt) return res.status(403).json({ error:I18n.t('Ce compte est temporairement désactivé. Contactez ARTY pour obtenir de l’aide.') });
    if (ownsMailbox(user)) verifyMailbox(db, user);
    if (canPromoteAdmin(db, user)) user.role = 'admin';
    else syncUserAccessRole(db, user);
    user.locale = req.locale;
    user.lastLoginAt = new Date().toISOString();
    const token = createToken(db, user);
    writeDB(db);
    const emailResult = await sendLoginAlertEmail(user);
    res.json({ success: true, token, user: publicUserAccount(user, db), emailStatus:emailResult.status });
  } catch (err) { console.error(err); res.status(500).json({ error: I18n.t('Erreur serveur') }); }
});

function linkGoogleIdentity(user, claims) {
  user.googleSubject = claims.sub;
  user.linkedProviders = [...new Set([...(user.linkedProviders || []), ...(user.password ? ['local'] : []), 'google'])];
  user.googleLinkedAt ||= new Date().toISOString();
}

app.post('/api/users/google/link', auth, async (req, res) => {
  const {credential} = req.body;
  if (!credential) return res.status(400).json({error:I18n.t('Pas de credential')});
  const accountId = req.session.userId;
  if (!ownsMailbox(readDB().users.find(user => user.id === accountId))) {
    return res.status(403).json({error:I18n.t('Vérifiez votre courriel avant d’associer Google.')});
  }
  let claims;
  try { claims = await verifyGoogleToken(credential); }
  catch (error) { return res.status(401).json({error:I18n.t('Échec Google: ') + error.message}); }
  const session = getSession(req);
  if (!session || session.userId !== accountId) return res.sendStatus(401);
  const db = readDB();
  const user = db.users.find(item => item.id === accountId);
  if (getConfiguredGoogleClientId(db) !== claims.clientId || !user || user.accountDisabledAt) return res.sendStatus(401);
  if (!ownsMailbox(user)) return res.status(403).json({error:I18n.t('Vérifiez votre courriel avant d’associer Google.')});
  const renamed=String(user.email || '').trim().toLowerCase()!==claims.email&&migrateOwner(db,user,claims,true);
  if (!renamed&&String(user.email || '').trim().toLowerCase() !== claims.email) {
    return res.status(409).json({error:I18n.t('Choisissez un compte Google qui utilise le courriel de votre compte ARTY.')});
  }
  if ((user.googleSubject && user.googleSubject !== claims.sub) || db.users.some(item => item.id !== accountId && item.googleSubject === claims.sub)) {
    return res.status(409).json({error:I18n.t('Ce compte est déjà lié à une autre identité Google.')});
  }
  linkGoogleIdentity(user,claims);
  const replacement=renamed?createToken(db,user):null;
  writeDB(db);
  res.json({success:true,user:publicUserAccount(user,db),...(replacement&&{token:replacement,identityRenamed:true})});
});

app.post('/api/users/google', async (req, res) => {
  try {
    const { credential } = req.body;
    if (!credential) return res.status(400).json({ error: I18n.t('Pas de credential') });
    const g = await verifyGoogleToken(credential);
    const db = readDB();
    if (getConfiguredGoogleClientId(db) !== g.clientId) return res.sendStatus(401);
    let user = db.users.find(item => item.googleSubject === g.sub);
    if (user && user.email !== g.email&&!migrateOwner(db,user,g)) return res.status(409).json({ error:I18n.t('Contactez ARTY pour modifier le courriel de votre compte Google.') });
    user ||= db.users.find(item => String(item.email || '').toLowerCase() === g.email);
    if (user?.googleSubject && user.googleSubject !== g.sub) return res.status(409).json({ error:I18n.t('Ce compte est déjà lié à une autre identité Google.') });
    if (user?.accountDisabledAt) return res.status(403).json({ error:I18n.t('Ce compte est temporairement désactivé. Contactez ARTY pour obtenir de l’aide.') });
    if (user && !user.googleSubject && !g.authoritative) {
      return res.status(409).json({ error:I18n.t('Récupérez votre compte par courriel si nécessaire. Connectez-vous avec votre mot de passe, puis sélectionnez « Associer Google » dans les paramètres.') });
    }
    const isNewAccount = !user;
    if(ownerRenameNeedsLink(db,g.email,user))
      return res.status(409).json({error:req.locale==='en'?'Sign in to the existing Arty account and link the renamed Google identity in your profile first.':'Connectez-vous au compte ARTY existant et associez votre identité Google renommée dans votre profil.'});
    if (!user) {
      user = { id:nextUserId(db), name:g.name, email:g.email, password:'', role:'user', provider:'google', picture:g.picture, phone:'', defaultAddress:normalizeAccountAddress(), createdAt:new Date().toISOString() };
      db.users.push(user);
    }
    if (g.authoritative) verifyMailbox(db, user);
    user.name ||= g.name;
    user.picture ||= g.picture;
    linkGoogleIdentity(user,g);
    user.lastLoginAt = new Date().toISOString();
    if (canPromoteAdmin(db, user)) user.role = 'admin';
    else syncUserAccessRole(db, user);
    user.locale = req.locale;
    const subscribed = isNewAccount && marketingOptIn.record(db, user.email,
      marketingOptIn.capture(req.body, marketingSignupDisclosure(), 'google-registration', req.locale, user.name, user.id));
    const token = createToken(db, user);
    writeDB(db);
    const emailResult = isNewAccount ? await sendAccountWelcomeEmail(user, '', subscribed) : await sendLoginAlertEmail(user);
    res.json({ success:true, token, user:publicUserAccount(user, db), emailStatus:emailResult.status });
  } catch (err) { res.status(401).json({ error: I18n.t('Échec Google: ') + err.message }); }
});

app.post('/api/users/logout', (req, res) => {
  const t = req.headers['authorization']?.replace('Bearer ','');
  if (t) {
    const db = readDB();
    const tokenHash = hashToken(t);
    db.sessions = (db.sessions || []).filter(s => s.tokenHash !== tokenHash && s.parentSessionHash !== tokenHash);
    writeDB(db);
  }
  res.json({success:true});
});
app.post('/api/users/forgot-password', async (req, res) => {
  const genericResponse = { success:true, message:I18n.t('Si un compte utilisant ce courriel existe, un lien de réinitialisation a été envoyé.') };
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!validEmail(email)) return res.json(genericResponse);
    const db = readDB();
    cleanExpiredPasswordResets(db);
    const user = (db.users || []).find(item => String(item.email || '').toLowerCase() === email && !item.accountDisabledAt);
    if (!user) { writeDB(db); return res.json(genericResponse); }
    const recent = (db.passwordResetTokens || []).find(item => item.userId === user.id && Date.now() - new Date(item.createdAt || 0).getTime() < 60000);
    if (recent) { writeDB(db); return res.json(genericResponse); }
    const rawToken = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    db.passwordResetTokens.push({
      tokenHash:hashToken(rawToken),
      userId:user.id,
      createdAt:now.toISOString(),
      expiresAt:new Date(now.getTime() + 30 * 60 * 1000).toISOString(),
      usedAt:''
    });
    writeDB(db);
    await sendPasswordResetEmail({ ...user, locale:req.locale }, rawToken);
    res.json(genericResponse);
  } catch (err) {
    console.error('Password reset request error:', err);
    res.json(genericResponse);
  }
});
app.post('/api/users/reset-password', async (req, res) => {
  try {
    const token = String(req.body.token || '').trim();
    const password = String(req.body.password || '');
    const confirmPassword = String(req.body.confirmPassword || '');
    if (!token) return res.status(400).json({ error:I18n.t('Lien de réinitialisation invalide') });
    if (password.length < 6) return res.status(400).json({ error:I18n.t('Le mot de passe doit contenir au moins 6 caractères') });
    if (password !== confirmPassword) return res.status(400).json({ error:I18n.t('Les mots de passe ne correspondent pas') });
    const tokenHash = hashToken(token);
    const initial = readDB();
    if (!initial.passwordResetTokens.some(item => item.tokenHash === tokenHash && !item.usedAt && Date.parse(item.expiresAt) > Date.now())) {
      return res.status(400).json({error:I18n.t('Ce lien est invalide ou expiré. Demandez un nouveau lien.')});
    }
    const hashed = await bcrypt.hash(password,10);
    const db = readDB();
    cleanExpiredPasswordResets(db);
    const reset = (db.passwordResetTokens || []).find(item => item.tokenHash === tokenHash && !item.usedAt);
    if (!reset) return res.status(400).json({ error:I18n.t('Ce lien est invalide ou expiré. Demandez un nouveau lien.') });
    const user = (db.users || []).find(item => item.id === reset.userId && !item.accountDisabledAt);
    if (!user) return res.status(400).json({ error:I18n.t('Compte introuvable') });
    reset.usedAt = new Date().toISOString();
    verifyMailbox(db, user, reset.usedAt);
    user.password = hashed;
    user.linkedProviders = [...new Set([...(user.linkedProviders || [user.provider || 'local']), 'local'])];
    if (canPromoteAdmin(db, user)) user.role = 'admin';
    else syncUserAccessRole(db, user);
    db.passwordResetTokens = (db.passwordResetTokens || []).filter(item => item.userId !== user.id || item.tokenHash === tokenHash);
    db.sessions = (db.sessions || []).filter(item => item.userId !== user.id);
    writeDB(db);
    const emailResult = await sendPasswordChangedEmail(user);
    res.json({ success:true, message:I18n.t('Votre mot de passe a été modifié. Vous pouvez maintenant vous connecter.'), emailStatus:emailResult.status });
  } catch (err) {
    console.error('Password reset error:', err);
    res.status(500).json({ error:I18n.t('Impossible de modifier le mot de passe') });
  }
});
app.put('/api/users/locale', auth, (req,res) => { const db=readDB(); const user=db.users.find(item=>item.id===req.session.userId); if(!user)return res.status(404).json({error:I18n.t('Compte introuvable')}); user.locale=req.locale; writeDB(db); res.json({success:true,locale:user.locale}); });

app.get('/api/staff-invite/accept', (req,res) => {
  const token = String(req.query.token || '').trim();
  if (!token) return res.status(400).send('Invalid invitation');
  const db = readDB(), tokenHash = hashToken(token), now = Date.now();
  const grant = (db.adminAccessGrants || []).find(item => item.active !== false && item.inviteTokenHash === tokenHash);
  if (!grant || !(Date.parse(grant.inviteExpiresAt) > now)) return res.status(400).send('This invitation is invalid or expired.');
  const acceptedAt = new Date().toISOString();
  grant.emailVerifiedAt = grant.emailVerifiedAt || acceptedAt;
  grant.acceptedAt = acceptedAt;
  grant.inviteTokenHash = '';
  grant.inviteExpiresAt = '';
  let user = db.users.find(item => String(item.email || '').trim().toLowerCase() === grant.email);
  if (user?.accountDisabledAt) return res.status(403).send('This account is disabled.');
  if (!user) {
    user = { id:nextUserId(db), email:grant.email, name:grant.name || grant.email.split('@')[0], role:'user', provider:'local', password:'', createdAt:acceptedAt };
    db.users.push(user);
  }
  verifyMailbox(db, user, acceptedAt);
  revokeAccountAccess(db, user);
  grant.verifiedUserId = user.id;
  syncUserAccessRole(db, user);
  writeDB(db);
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'no-store');
  const site = normalizePublicUrl();
  res.redirect(`${site}/?staff=accepted#/forgot-password`);
});

// Both workspaces share the owner-only staff grant implementation.
function staffAccessOwner(req,res,next){
  if(req.path.startsWith('/api/crm/')){const session=getSession(req);if(!session||session.audience!=='crm')return res.sendStatus(401);}
  res.set('Cache-Control','private, no-store');return fullAdminOnly(req,res,next);
}
app.get(['/api/admin/access-grants','/api/crm/business/team'], staffAccessOwner, (req,res) => {
  const db=readDB();
  res.json((db.adminAccessGrants || []).map(grant => publicStaffGrant(db,grant)).sort((a,b)=>String(a.name||a.email).localeCompare(String(b.name||b.email))));
});
app.get(['/api/admin/access-grants/audit','/api/crm/business/team/audit'], staffAccessOwner, (req,res) => {
  const events = readDB().crmAuditEvents || [];
  const end = req.query.before ? events.findIndex(event=>event.id===req.query.before) : events.length;
  if (end<0) return res.sendStatus(400);
  const page = events.slice(Math.max(0,end-100),end).reverse();
  res.set('Cache-Control','private, no-store').json({ events:page, nextBefore:end>100?page.at(-1).id:null });
});
app.post(['/api/admin/access-grants','/api/crm/business/team'], staffAccessOwner, async (req,res) => {
  const db=readDB(), email=String(req.body.email||'').trim().toLowerCase(), name=String(req.body.name||'').replace(/\s+/g,' ').trim().slice(0,80);
  if (!validEmail(email)) return res.status(400).json({error:I18n.t('Courriel invalide')});
  if ((db.adminEmails||[]).includes(email)) return res.status(400).json({error:I18n.t('Ce compte possède déjà un accès administrateur complet')});
  if ((db.adminAccessGrants||[]).some(grant=>String(grant.email||'').toLowerCase()===email)) return res.status(400).json({error:I18n.t('Un accès existe déjà pour ce courriel')});
  const permissions=normalizeStaffPermissions(req.body.permissions);
  if (!permissions.length) return res.status(400).json({error:I18n.t('Sélectionnez au moins une permission')});
  const crmTeamId=crmAccess.normalizeTeamId(req.body.crmTeamId ?? '');
  if(crmTeamId===null)return res.sendStatus(400);
  const now=new Date().toISOString(), grant={id:'STAFF-'+crypto.randomBytes(6).toString('hex').toUpperCase(),email,name,permissions,crmTeamId,active:true,verifiedUserId:null,createdAt:now,updatedAt:now,createdBy:req.session.email||''};
  const rawToken=createStaffInviteToken(grant);
  db.adminAccessGrants=db.adminAccessGrants||[];db.adminAccessGrants.push(grant);
  crmAudit.record(db,req.session,'staff.invited',grant.id,crmAudit.grantState(grant));
  writeDB(db);
  const emailResult=crmEmailAllowed(req.session)?await sendStaffAccessInviteEmail(grant,rawToken):{status:'disabled'};
  res.json({success:true,grant:publicStaffGrant(db,grant),emailStatus:emailResult.status});
});
app.put(['/api/admin/access-grants/:id','/api/crm/business/team/:id'], staffAccessOwner, (req,res) => {
  const db=readDB(), grant=(db.adminAccessGrants||[]).find(item=>String(item.id)===String(req.params.id));
  if(!grant)return res.status(404).json({error:I18n.t('Accès introuvable')});
  if(crmEditConflict(req,grant))return res.sendStatus(409);
  const permissions=normalizeStaffPermissions(req.body.permissions);
  if(!permissions.length)return res.status(400).json({error:I18n.t('Sélectionnez au moins une permission')});
  const crmTeamId=crmAccess.normalizeTeamId(req.body.crmTeamId ?? grant.crmTeamId ?? '');
  if(crmTeamId===null)return res.sendStatus(400);
  const before=crmAudit.grantState(grant);
  grant.name=String(req.body.name??grant.name??'').replace(/\s+/g,' ').trim().slice(0,80);grant.permissions=permissions;grant.crmTeamId=crmTeamId;
  grant.active=req.body.active===undefined?grant.active:req.body.active!==false;grant.updatedAt=new Date().toISOString();
  const user=(db.users||[]).find(item=>String(item.email||'').trim().toLowerCase()===String(grant.email||'').trim().toLowerCase());
  if(!grant.active){delete grant.inviteTokenHash;delete grant.inviteExpiresAt;}
  if(user && !isFullAdmin(db,user)) {
    if(grant.verifiedUserId===undefined && grant.acceptedAt && user.role==='staff' && ownsMailbox(user)) grant.verifiedUserId=user.id;
    syncUserAccessRole(db,user);
    if(!grant.active) revokeAccountAccess(db,user);
  }
  crmAudit.record(db,req.session,'staff.updated',grant.id,{before,after:crmAudit.grantState(grant)});
  writeDB(db);res.json({success:true,grant:publicStaffGrant(db,grant)});
  if(user && (!grant.active || !permissions.includes('leads'))) app.locals.offboardCrmWorkspace?.(String(user.id));
});
app.post(['/api/admin/access-grants/:id/resend','/api/crm/business/team/:id/resend'], staffAccessOwner, async (req,res) => {
  const db=readDB(), grant=(db.adminAccessGrants||[]).find(item=>String(item.id)===String(req.params.id));
  if(!grant)return res.status(404).json({error:I18n.t('Accès introuvable')});
  if(grant.active===false)return res.sendStatus(409);
  grant.updatedAt=new Date().toISOString();const rawToken=createStaffInviteToken(grant);
  crmAudit.record(db,req.session,'staff.invite_resent',grant.id);writeDB(db);
  const emailResult=crmEmailAllowed(req.session)?await sendStaffAccessInviteEmail(grant,rawToken):{status:'disabled'};
  res.json({success:true,emailStatus:emailResult.status,grant:publicStaffGrant(db,grant)});
});
app.delete(['/api/admin/access-grants/:id','/api/crm/business/team/:id'], staffAccessOwner, (req,res) => {
  const db=readDB(), index=(db.adminAccessGrants||[]).findIndex(item=>String(item.id)===String(req.params.id));
  if(index<0)return res.status(404).json({error:I18n.t('Accès introuvable')});
  const [removed]=db.adminAccessGrants.splice(index,1);const user=(db.users||[]).find(item=>String(item.email||'').trim().toLowerCase()===String(removed.email||'').trim().toLowerCase());
  if(user&&!isFullAdmin(db,user)){user.role='user';revokeAccountAccess(db,user);}
  crmAudit.record(db,req.session,'staff.removed',removed.id,crmAudit.grantState(removed));
  writeDB(db);res.json({success:true});
  if(user) app.locals.offboardCrmWorkspace?.(String(user.id));
});

function crmEmailAllowed(session) {
  return session?.audience !== 'crm' || process.env.ARTY_CRM_TRANSACTIONAL_EMAIL === '1';
}

function crmEditConflict(req, record) {
  return req.session?.audience==='crm' && req.body?.expectedUpdatedAt!==(record.updatedAt||'');
}
app.patch('/api/admin/crm/customers/:email/account', adminOnly, (req,res) => {
  const db=readDB(),email=String(req.params.email||'').trim().toLowerCase(),user=(db.users||[]).find(u=>String(u.email||'').trim().toLowerCase()===email);
  if(!sessionCanAccessCrmCustomer(db,req.session,email))return res.status(403).json({error:I18n.t('Ce client ne vous est pas assigné')});
  if(!user)return res.status(404).json({error:I18n.t('Compte introuvable')});
  if(req.body?.name!==undefined)user.name=String(req.body.name||'').replace(/\s+/g,' ').trim().slice(0,100);
  if(req.body?.phone!==undefined)user.phone=String(req.body.phone||'').replace(/\s+/g,' ').trim().slice(0,30);
  if(['fr','en'].includes(req.body?.locale))user.locale=req.body.locale;
  user.updatedAt=new Date().toISOString();writeDB(db);res.json({success:true,user:publicUserAccount(user,db)});
});
app.post('/api/admin/crm/customers/:email/disable', adminOnly, (req,res) => {
  const db=readDB(),email=String(req.params.email||'').trim().toLowerCase(),user=(db.users||[]).find(u=>String(u.email||'').trim().toLowerCase()===email);
  if(!sessionCanAccessCrmCustomer(db,req.session,email))return res.status(403).json({error:I18n.t('Ce client ne vous est pas assigné')});
  if(!user)return res.status(404).json({error:I18n.t('Compte introuvable')});
  if(user.role==='admin'||(db.adminEmails||[]).map(v=>String(v).toLowerCase()).includes(email))return res.status(400).json({error:I18n.t('Un compte propriétaire ne peut pas être désactivé ici')});
  const disabled=req.body?.disabled!==false,now=new Date().toISOString();
  user.accountDisabledAt=disabled?now:'';user.accountDisabledBy=disabled?(req.session.email||'admin'):'';user.updatedAt=now;
  if(disabled)db.sessions=(db.sessions||[]).filter(s=>s.userId!==user.id);
  writeDB(db);res.json({success:true,disabled,disabledAt:user.accountDisabledAt||''});
});
app.post('/api/admin/crm/customers/:email/password-reset', adminOnly, async (req,res) => {
  const db=readDB(),email=String(req.params.email||'').trim().toLowerCase(),user=(db.users||[]).find(u=>String(u.email||'').trim().toLowerCase()===email);
  if(!sessionCanAccessCrmCustomer(db,req.session,email))return res.status(403).json({error:I18n.t('Ce client ne vous est pas assigné')});
  if(!user)return res.status(404).json({error:I18n.t('Compte introuvable')});
  if(user.accountDisabledAt)return res.status(409).json({error:I18n.t('Ce compte est temporairement désactivé.')});
  cleanExpiredPasswordResets(db);const rawToken=crypto.randomBytes(32).toString('hex'),now=new Date();
  db.passwordResetTokens=db.passwordResetTokens||[];db.passwordResetTokens.push({tokenHash:hashToken(rawToken),userId:user.id,createdAt:now.toISOString(),expiresAt:new Date(now.getTime()+30*60*1000).toISOString(),usedAt:''});
  writeDB(db);const result=await sendPasswordResetEmail(user,rawToken);res.json({success:true,emailStatus:result.status});
});
app.post('/api/admin/crm/customers/:email/resend-welcome', adminOnly, async (req,res) => {
  const db=readDB(),email=String(req.params.email||'').trim().toLowerCase(),user=(db.users||[]).find(u=>String(u.email||'').trim().toLowerCase()===email);
  if(!sessionCanAccessCrmCustomer(db,req.session,email))return res.status(403).json({error:I18n.t('Ce client ne vous est pas assigné')});
  if(!user)return res.status(404).json({error:I18n.t('Compte introuvable')});
  const result=await sendAccountWelcomeEmail(user,Date.now().toString(36));res.json({success:true,emailStatus:result.status});
});
app.get('/api/admin/categories', adminOnly, (req,res) => res.json(readDB().categories || []));
app.get('/api/admin/announcement', adminOnly, (req,res) => res.json(readDB().announcement || {}));

app.get('/api/users/me', auth, (req, res) => { const db=readDB(); const u=db.users.find(u=>u.id===req.session.userId); if(!u) return res.status(404).json({error:I18n.t('Non trouvé')}); res.json(publicUserAccount(u,db)); });
app.get('/api/users/marketing-preferences', auth, (req,res) => {
  const db=readDB(),user=(db.users||[]).find(u=>u.id===req.session.userId);
  if(!user)return res.status(404).json({error:I18n.t('Compte introuvable')});
  const key=String(user.email||'').trim().toLowerCase(),meta=(db.crmCustomers&&db.crmCustomers[key])||{};
  res.json({preferredLanguage:['fr','en'].includes(meta.preferredLanguage)?meta.preferredLanguage:I18n.normalize(user.locale),marketingConsent:meta.marketingConsent===true,marketingConsentAt:meta.marketingConsentAt||'',emailEngagementConsent:meta.emailEngagementConsent===true});
});
app.put('/api/users/marketing-preferences', auth, (req,res) => {
  const db=readDB(),user=(db.users||[]).find(u=>u.id===req.session.userId);
  if(!user)return res.status(404).json({error:I18n.t('Compte introuvable')});
  const key=String(user.email||'').trim().toLowerCase(),now=new Date().toISOString();
  db.crmCustomers=db.crmCustomers&&typeof db.crmCustomers==='object'&&!Array.isArray(db.crmCustomers)?db.crmCustomers:{};
  const existing=db.crmCustomers[key]||{},next={...existing,updatedAt:now,updatedBy:key};
  if(['fr','en'].includes(req.body?.preferredLanguage)){next.preferredLanguage=req.body.preferredLanguage;user.locale=req.body.preferredLanguage}
  if(req.body?.marketingConsent===true&&existing.marketingConsent!==true){
    const evidence=marketingOptIn.capture(req.body,marketingSignupDisclosure(),'account',req.locale,user.name,user.id);
    if(!evidence)return res.status(400).json({error:legal.t(req.locale,'Le formulaire d’abonnement a changé. Rechargez la page.',
      'The subscription form changed. Reload the page.')});
    Object.assign(next,{marketingConsent:true,marketingConsentAt:evidence.at,marketingConsentSource:evidence.source,
      marketingConsentEvidence:evidence,marketingConsentLocale:evidence.locale,marketingConsentName:evidence.name});
  }else if(req.body?.marketingConsent===false&&existing.marketingConsent!==false){
    Object.assign(next,{marketingConsent:false,marketingConsentAt:now,marketingConsentSource:'account'});
  }
  if (typeof req.body?.emailEngagementConsent === 'boolean' && req.body.emailEngagementConsent !== existing.emailEngagementConsent) {
    next.emailEngagementConsent = req.body.emailEngagementConsent;
    next.emailEngagementConsentAt = now;
  }
  db.crmCustomers[key]=next;writeDB(db);
  res.json({success:true,preferredLanguage:next.preferredLanguage||I18n.normalize(user.locale),marketingConsent:next.marketingConsent===true,marketingConsentAt:next.marketingConsentAt||'',emailEngagementConsent:next.emailEngagementConsent===true});
});

app.put('/api/users/me', auth, async (req, res) => {
  const {name,currentPassword,newPassword,phone,defaultAddress} = req.body;
  const cleanName = String(name || '').replace(/\s+/g, ' ').trim();
  if (cleanName.length < 2 || cleanName.length > 80) return res.status(400).json({error:I18n.t('Entrez un nom valide')});
  const checked = readDB().users.find(item => item.id === req.session.userId);
  if (!checked) return res.sendStatus(404);
  let hashed;
  if (newPassword) {
    if (!checked.password || !currentPassword) return res.status(400).json({error:I18n.t('Mot de passe actuel requis')});
    if (String(newPassword).length < 6) return res.status(400).json({error:I18n.t('Le nouveau mot de passe doit contenir au moins 6 caractères')});
    if (!(await bcrypt.compare(String(currentPassword),checked.password))) return res.status(400).json({error:I18n.t('Mot de passe actuel incorrect')});
    hashed = await bcrypt.hash(String(newPassword),10);
  }
  const session = getSession(req);
  const db = readDB(), user = db.users.find(item => item.id === session?.userId);
  if (!user || user.password !== checked.password) return res.status(401).json({error:I18n.t('Non authentifié')});
  user.name = cleanName;
  user.phone = String(phone || '').replace(/\s+/g, ' ').trim().slice(0, 30);
  user.defaultAddress = normalizeAccountAddress(defaultAddress, user.defaultAddress);
  if (hashed) {
    user.password = hashed;
    db.sessions = db.sessions.filter(item => item.userId !== user.id || item.tokenHash === session.tokenHash);
    db.passwordResetTokens = db.passwordResetTokens.filter(item => item.userId !== user.id);
  }
  writeDB(db);
  const emailResult = hashed ? await sendPasswordChangedEmail(user) : {status:'not_needed'};
  res.json({success:true,user:publicUserAccount(user, db),emailStatus:emailResult.status});
});

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

app.post('/api/checkout-quote', optionalAuth, (req, res) => {
  const db = readDB();
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  const address = req.body?.address && typeof req.body.address === 'object' ? req.body.address : {};
  const promoCode = String(req.body?.promoCode || '').trim().toUpperCase();
  if (!rawItems.length) return res.status(400).json({ error: I18n.t('Aucun article') });
  const built = buildOrderItems(db, rawItems);
  if (built.error) return res.status(400).json({ error: built.error });
  const needsShipping = built.items.some(item => item.type !== 'event-ticket');
  if (needsShipping && String(address.country || 'Canada').trim() && !commerceCore.isCanada(address.country) && commerceCore.normalizeCommerceConfig(db.commerceConfig).shipping.canadaOnly) return res.status(400).json({ error: I18n.t('La livraison est actuellement disponible au Canada seulement') });
  const pricing = priceOrder(db, built.items, promoCode, address);
  const pricingError = checkoutPaymentAmountError(pricing.total);
  if (pricingError) return res.status(400).json({error:pricingError});
  res.json(checkoutPricingView(db,pricing));
});

function checkoutPricingView(db,pricing,policies=checkoutPolicies(db,pricing.items)){
  return {
    success:true,subtotal:pricing.subtotal,discountTotal:pricing.discountTotal,discountsApplied:pricing.discountsApplied,
    promoCode:pricing.promoCode,promoCodeValid:pricing.promoCodeValid,promoCodeQualified:pricing.promoCodeQualified,
    promoCodeApplied:pricing.promoCodeApplied,promoDiscountTotal:pricing.promoDiscountTotal,merchandiseTotal:pricing.merchandiseTotal,
    shippingTotal:pricing.shippingTotal,shippingBasePrice:pricing.shippingBasePrice,
    shippingQualifyingSubtotal:pricing.shippingQualifyingSubtotal,freeShippingApplied:pricing.freeShippingApplied,
    freeShippingThreshold:productStorefront.shippingOffer(commerceCore.normalizeCommerceConfig(db.commerceConfig)),
    needsShipping:pricing.needsShipping,taxTotal:pricing.taxTotal,taxLines:pricing.taxLines,taxProvince:pricing.taxProvince,
    taxRate:pricing.taxRate,total:pricing.total,policyVersions:policies.map(policy=>policy.id),
    documents:policies.map(policy=>({slug:legal.names[policy.document],version:policy.id}))
  };
}

let legacyPolicyIndex,legacyContractPolicies,legacyPrivacyDocument;
function legacyPublicPolicy(key) {
  if(key==='sales'||key==='privacy')legacyPolicyIndex ||= fs.readFileSync(path.join(PUBLIC_DIR,'index.html'),'utf8');
  if(key==='sales')return legacyContractPolicies ||= legal.legacySales(legacyPolicyIndex,I18n);
  if(key==='privacy')return legacyPrivacyDocument ||= legal.legacyPrivacy(legacyPolicyIndex,I18n);
  return null;
}

function contractMerchant(db) {
  const verified=legal.confirmedBusiness(db);
  return {brand:'Arty Création',email:businessEmailAddress('info'),...verified};
}

function checkoutPolicies(db,items){
  const keys=['sales','returns'];
  if(items.some(item=>item.type!=='event-ticket'))keys.push('shipping');
  if(items.some(item=>item.type==='event-ticket'))keys.push('publicEvents');
  if(items.some(item=>['custom-photo','custom-studio','custom-bag'].includes(item.type)))keys.push('studio');
  return legal.policySet(db,keys,legacyPublicPolicy('sales'));
}

function buildSalesQuoteContract(db, snapshot, pipeline) {
  const items = snapshot.lines.map(line => ({
    name:line.name, qty:line.quantity, unitPrice:line.unitCents/100, lineTotal:line.lineCents/100,
    type:line.kitId == null ? 'crm-service' : 'kit',
  }));
  const pricing = {
    items, subtotal:snapshot.subtotalCents/100, discountTotal:snapshot.discountCents/100,
    shippingTotal:snapshot.shippingCents/100, total:snapshot.totalCents/100, needsShipping:snapshot.needsShipping,
    taxLines:snapshot.taxLines.map(line=>({code:line.code,label:line.code,amount:line.amountCents/100})),
  };
  return agreements.makeOrderSnapshot({pricing, identity:{name:snapshot.recipient,email:snapshot.email,company:snapshot.company},
    address:snapshot.address, business:contractMerchant(db), policies:checkoutPolicies(db,items), provider:pipeline==='product'?'Stripe':''});
}

function checkoutProposal(db, body, session) {
  const rawItems=body.items,checkoutMode=body.checkoutMode;
  const customer=body.customer && typeof body.customer==='object' ? body.customer : {};
  const address=body.address && typeof body.address==='object' ? body.address : {};
  if (!Array.isArray(rawItems) || !rawItems.length) return {status:400,error:I18n.t('Aucun article')};

  const built = buildOrderItems(db, rawItems);
  if (built.error) return {status:400,error:built.error};

  const user = session?.userId ? (db.users || []).find(u => u.id === session.userId) : null;
  const customerName = String(customer.name || user?.name || '').trim();
  const customerEmail = String(customer.email || user?.email || '').trim().toLowerCase();
  const customerPhone = String(customer.phone || '').trim();

  if (!customerName) return {status:400,error:I18n.t('Nom requis')};
  if (!validEmail(customerEmail)) return {status:400,error:I18n.t('Courriel valide requis')};
  const needsShipping = built.items.some(item => item.type !== 'event-ticket');
  const shippingAddressError = commerceCore.validateShippingAddress(db.commerceConfig, address, needsShipping);
  if (shippingAddressError) return {status:400,error:I18n.t(shippingAddressError)};

  const pricing = priceOrder(db, built.items, body?.promoCode || '', address);
  const pricingError = checkoutPaymentAmountError(pricing.total);
  if (pricingError) return {status:400,error:pricingError};
  if (pricing.promoCode && !pricing.promoCodeValid) return {status:400,error:I18n.t('Code promo invalide ou expiré')};
  if (pricing.promoCode && pricing.promoCodeValid && !pricing.promoCodeQualified) return {status:400,error:I18n.t('Les conditions du code promo ne sont pas remplies')};
  const hasEventTickets = pricing.items.some(item => item.type === 'event-ticket');
  if (hasEventTickets && pricing.total > 0 && !isTicketPaymentEnabled()) return {status:503,error:I18n.t('Le paiement sécurisé des billets doit être entièrement configuré avant la vente')};
  const identity={name:customerName,email:customerEmail,phone:customerPhone,userId:user?.id || null};
  const formattedAddress = Object.fromEntries(['line1','city','province','postal','country','notes'].map(field=>
    [field,String(address[field] || (field==='country'?'Canada':'')).trim()]));
  const merchant=contractMerchant(db);
  const snapshot=agreements.makeOrderSnapshot({pricing,identity,address:formattedAddress,business:merchant,
    provider:pricing.total===0?'—':isStripeEnabled()?'Stripe':'—',policies:checkoutPolicies(db,pricing.items)});
  if(merchant.shippingTimingFr&&merchant.shippingTimingEn)snapshot.deliveryTiming={fr:merchant.shippingTimingFr,en:merchant.shippingTimingEn};
  return {snapshot,user,customerName,customerEmail,customerPhone,address,checkoutMode,pricing,hasEventTickets};
}

app.use('/api/checkout/agreement',createRateLimiter({windowMs:10*60*1000,max:80,scope:'checkout-agreement'}));
app.post('/api/checkout/agreement',optionalAuth,(req,res)=>{
  const db=readDB();
  const proposed=checkoutProposal(db,req.body || {},req.session);
  if(proposed.error)return res.status(proposed.status).json({error:proposed.error});
  res.set('Cache-Control','no-store').json({
    ...agreements.offer(proposed.snapshot),
    pricing:checkoutPricingView(db,proposed.pricing,proposed.snapshot.policies),
    fr:agreements.agreementBody(proposed.snapshot,'fr'),
    en:agreements.agreementBody(proposed.snapshot,'en')
  });
});

app.post('/api/checkout/agreement/pdf',optionalAuth,async(req,res)=>{
  try{
    const proposed=checkoutProposal(readDB(),req.body || {},req.session);
    if(proposed.error)return res.status(proposed.status).json({error:proposed.error});
    if(!agreements.verify(req.body?.offerToken,proposed.snapshot))return res.sendStatus(409);
    const language=I18n.normalize(req.body?.agreementLanguage);
    const bytes=await agreements.agreementPdf({snapshot:proposed.snapshot,language});
    res.set('Cache-Control','no-store').type('application/pdf').attachment('arty-order-review-'+language+'.pdf').send(bytes);
  }catch{res.sendStatus(500);}
});

// ========== ORDERS & BOOKINGS ==========
app.post('/api/orders', optionalAuth, async (req, res) => {
  await reconcileExpiredEventSeatHolds();
  const currentSession = getSession(req);
  if (req.session && !currentSession) return res.sendStatus(401);
  req.session = currentSession;
  const db = readDB();
  const prepared = checkoutProposal(db,req.body || {},req.session);
  if (prepared.error) return res.status(prepared.status).json({error:prepared.error});
  const {user,customerName,customerEmail,customerPhone,address,checkoutMode,pricing,hasEventTickets,snapshot}=prepared;
  const acceptance=req.body?.agreement;
  const offer=agreements.verify(acceptance?.token,snapshot);
  if (!offer || !agreements.acceptanceValid(acceptance)) return res.status(409).json({
    error:I18n.language()==='en' ? 'Review and accept the current order agreement before placing your order.' :
      'Consultez et acceptez le contrat de commande actuel avant de commander.',
    code:'agreement_required'
  });
  if ((db.orders || []).some(item=>item.agreement?.offerId===offer.id)) return res.status(409).json({code:'agreement_used',
    error:I18n.language()==='en'?'This agreement was already submitted. Check your order before trying again.':
      'Ce contrat a déjà été soumis. Vérifiez votre commande avant de réessayer.'});
  const orderId = 'ARTY-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const complimentary = pricing.total === 0;
  const stripeEnabled = !complimentary && isStripeEnabled();
  const paymentEnvironment = stripeEnabled ? stripeEnvironment() : 'manual';
  const isTestOrder = stripeEnabled && paymentEnvironment === 'test';
  const inventoryResult = isTestOrder ? { success:true } : reserveInventoryForItems(db, pricing.items, orderId);
  if (inventoryResult.error) return res.status(400).json({ error: inventoryResult.error });
  const eventSeatResult = isTestOrder ? { success:true, reserved:0 } : reserveEventSeatsForItems(db, pricing.items);
  if (eventSeatResult.error) {
    return res.status(400).json({ error: eventSeatResult.error });
  }

  const createdAt = new Date().toISOString();
  const order = {
    id: orderId,
    locale: acceptance.language,
    agreement:agreements.accept(acceptance,snapshot,orderId,{offerId:offer.id,frenchDeliveredAt:new Date(offer.issuedAt).toISOString()}),
    userId: user?.id || null,
    checkoutMode: user ? 'account' : (checkoutMode === 'guest' ? 'guest' : 'guest'),
    customer: { name: customerName, email: customerEmail, phone: customerPhone },
    guestEmail: user ? '' : customerEmail,
    items: pricing.items,
    address: {
      line1: String(address.line1 || '').trim(),
      city: String(address.city || '').trim(),
      province: String(address.province || '').trim(),
      postal: String(address.postal || '').trim(),
      country: String(address.country || 'Canada').trim(),
      notes: String(address.notes || '').trim()
    },
    subtotal: pricing.subtotal,
    discountTotal: pricing.discountTotal,
    discountsApplied: pricing.discountsApplied,
    promoCode: pricing.promoCode || '',
    promoCodeApplied: !!pricing.promoCodeApplied,
    merchandiseTotal: pricing.merchandiseTotal,
    shippingTotal: pricing.shippingTotal,
    shippingBasePrice: pricing.shippingBasePrice,
    shippingQualifyingSubtotal: pricing.shippingQualifyingSubtotal,
    freeShippingApplied: pricing.freeShippingApplied,
    taxTotal: pricing.taxTotal,
    taxLines: pricing.taxLines,
    taxProvince: pricing.taxProvince,
    taxRate: pricing.taxRate,
    marketingAttribution: privacyConsent.attribution(req,marketingCore,req.body?.marketingAttribution),
    total: pricing.total,
    status: 'en attente de paiement',
    statusHistory: [{ from: '', to: 'en attente de paiement', at: createdAt, by: 'client' }],
    tracking: { carrier: '', number: '', url: '', estimatedDelivery: '', updatedAt: '' },
    paymentStatus: 'pending',
    paymentProvider: complimentary ? 'complimentary' : stripeEnabled ? 'stripe' : (process.env.PAYMENT_PROVIDER || 'not_connected'),
    paymentSetup: stripeEnabled ? { createdAt, state:'creating' } : undefined,
    paymentEnvironment,
    isTest: isTestOrder,
    paymentReference: '',
    inventoryReserved: !isTestOrder && Boolean(inventoryResult.tracked?.length),
    inventoryReservation: inventoryResult.tracked?.length ? { tracked:inventoryResult.tracked, expiresAt:new Date(Date.now() + inventoryHoldDuration).toISOString(), releasedAt:'' } : undefined,
    inventoryRestocked: false,
    eventSeatsReserved: !isTestOrder && eventSeatResult.reserved > 0,
    eventSeatsReleased: false,
    eventHoldExpiresAt: hasEventTickets && !isTestOrder ? new Date(Math.min(Date.now() + seatHolds.HOLD_DURATION_MS, ...groupEventTicketItems(pricing.items).map(group=>eventLifecycle.eventEndMs((db.events||[]).find(item=>Number(item.id)===group.eventId))))).toISOString() : '',
    ticketBookingIds: [],
    refundStatus: 'none',
    refundedTotal: 0,
    createdAt,
    updatedAt: createdAt
  };

  const evidence = !isTestOrder && marketingOptIn.capture(req.body, marketingSignupDisclosure(), 'checkout', req.locale, customerName, orderId);
  if (evidence) order.marketingOptIn = evidence;

  // Commit the seat reservation synchronously before awaiting Stripe. Otherwise
  // concurrent checkouts can both read the same remaining capacity and oversell.
  if (!db.orders) db.orders = [];
  db.orders.push(order);
  if (complimentary) {
    order.status = 'payée';
    order.paymentStatus = 'paid';
    order.paidAt = createdAt;
    order.statusHistory.push({from:'en attente de paiement',to:'payée',at:createdAt,by:'system:zero-total'});
    ensurePaidOrderBookings(db,order);
  }
  writeDB(db);
  if (complimentary) {
    const delivery = await deliverPaidOrderCommunications(order.id);
    return res.json({success:true,order:{...order,marketingOptIn:undefined},payment:{provider:'complimentary',status:'paid',tickets:delivery.tickets}});
  }

  let payment = {
    status: 'provider_not_connected',
    provider: order.paymentProvider,
    redirectUrl: '',
    message: I18n.t('Le fournisseur de paiement n’est pas encore connecté. La commande est enregistrée en attente de paiement.')
  };

  if (stripeEnabled) {
    try {
      const pi = await createStripePaymentIntentForOrder(order);
      const persisted = mutateDB(db => {
        const saved = syncOrderFromStripePaymentIntent(db, pi, 'checkout-setup');
        if (!saved || saved.id !== order.id) return false;
        saved.paymentSetup = { ...saved.paymentSetup, state:'created' };
        return saved;
      });
      if (req.session && !getSession(req)) return res.sendStatus(401);
      if (!persisted || persisted.status === 'annulée') return res.status(409).json({error:I18n.t('La réservation de cette commande est terminée')});
      Object.assign(order, persisted);
      payment = {
        status: 'requires_payment',
        provider: 'stripe',
        publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
        clientSecret: pi.client_secret || '',
        paymentIntentId: pi.id || '',
        message: 'Stripe payment ready.'
      };
    } catch (err) {
      console.error('Stripe PaymentIntent error:', err.message);
      mutateDB(db => {
        const persisted = (db.orders || []).find(item => item.id === order.id);
        if (!persisted || persisted.paymentReference) return false;
        persisted.paymentSetup.lastErrorAt = new Date().toISOString();
      });
      return res.status(500).json({error:legal.t(req.locale,'Paiement Stripe non disponible. Votre commande est enregistrée.','Stripe payment is unavailable. Your order was recorded.')});
    }
  }

  if(!stripeEnabled&&validEmail(customerEmail)){
    try{
      await sendTransactionalEmail({
        to:customerEmail,subject:legal.t(acceptance.language,'Contrat de commande Arty','Arty order agreement'),
        text:legal.t(acceptance.language,'Votre commande est enregistrée. Le paiement reste à faire. Votre contrat est joint.',
          'Your order was recorded. Payment is still due. Your agreement is attached.'),
        attachments:await contractAttachments(order.agreement),idempotencyKey:'order-agreement-'+order.id,replyTo:departmentMail.routingEnabled()?'billing':'orders',sender:'billing'
      });
    }catch(error){console.error('Order agreement delivery failed:',error.name);}
  }
  res.json({ success: true, order: { ...order, marketingOptIn: undefined }, payment });
});
app.get('/api/orders/:id/agreement.pdf',auth,async(req,res)=>{
  const order=(readDB().orders||[]).find(row=>row.id===req.params.id && row.userId===req.session.userId);
  if(!order?.agreement)return res.sendStatus(404);
  try{
    const attachment=await agreements.agreementPdf({...order.agreement,paidAt:order.paidAt});
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}).type('application/pdf').attachment('arty-order-agreement.pdf').send(attachment);
  }catch{res.sendStatus(500);}
});

function customerOrderView(order) {
  const { paymentReference, stripe, inventoryReserved, inventoryRestocked, marketingOptIn, marketingOptInProcessedAt, marketingOptInRecorded, userId, cancellation, ...safeOrder } = order;
  return {
    ...safeOrder,
    cancellation:cancellation?{reason:cancellation.reason,at:cancellation.at}:undefined,
    statusHistory: (order.statusHistory || []).map(entry => ({ from: entry.from || '', to: entry.to || '', at: entry.at || '' }))
  };
}
app.get('/api/orders/mine', auth, (req, res) => {
  const db=readDB();
  res.json((db.orders||[]).filter(o=>o.userId===req.session.userId).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).map(customerOrderView));
});

const SUPPORT_TOPICS = ['commande', 'livraison', 'produit', 'paiement', 'événement', 'autre','technique'];
const SUPPORT_STATUSES = ['nouvelle', 'en cours', 'répondue', 'fermée'];
const SUPPORT_PRIORITIES = ['low','normal','high','urgent'];
function supportMessages(request) {
  if (Array.isArray(request.messages) && request.messages.length) return request.messages.map(message=>({
    id:String(message.id||''),role:['customer','staff'].includes(message.role)?message.role:'customer',
    body:String(message.body||'').slice(0,message.gmailKey?18000:3000),at:message.at||request.createdAt||'',by:String(message.by||''),
    ...(message.delivery&&{delivery:String(message.delivery)}),
    ...(message.recipient&&{recipient:String(message.recipient)}),
    ...(Array.isArray(message.attachments)&&{attachments:message.attachments.slice(0,15).map(file=>({name:String(file.name||'').slice(0,160),type:String(file.type||'').slice(0,120)}))})
  })).filter(message=>message.body);
  const messages=[{id:`${request.id}-customer-1`,role:'customer',body:String(request.message||''),at:request.createdAt||'',by:request.customer?.email||''}];
  if(request.adminReply)messages.push({id:`${request.id}-staff-legacy`,role:'staff',body:String(request.adminReply),at:request.repliedAt||request.updatedAt||'',by:request.assignedTo||'ARTY'});
  return messages.filter(message=>message.body);
}
function supportAdminView(db, request) {
  const email=String(request.customer?.email||'').trim().toLowerCase();
  const customer=crmCore.customerDetail(db,email);
  const linkedOrders=(db.orders||[]).filter(order=>(request.userId!=null&&order.userId===request.userId)||(email&&String(order.customer?.email||'').trim().toLowerCase()===email));
  const order=request.orderId?linkedOrders.find(item=>String(item.id)===String(request.orderId)):null;
  const spend=linkedOrders.filter(order=>order.paymentStatus==='paid'||['payée','préparation','expédiée','livrée'].includes(String(order.status||''))).reduce((sum,order)=>sum+Number(order.total||0),0);
  const activityDates=[
    customer?.summary?.lastActivity||'',
    ...linkedOrders.map(order=>order.updatedAt||order.createdAt||''),
    request.updatedAt||request.createdAt||''
  ].filter(Boolean).sort();
  return {
    ...request,
    department:departmentMail.department(request),
    sender:departmentMail.address(departmentMail.channel(request)),
    priority:SUPPORT_PRIORITIES.includes(String(request.priority||''))?request.priority:'normal',
    assignedTo:String(request.assignedTo||''),
    internalNotes:Array.isArray(request.internalNotes)?request.internalNotes:[],
    history:Array.isArray(request.history)?request.history:[],
    messages:supportMessages(request),
    customerContext:{
      hasAccount:!!customer?.summary?.hasAccount,
      orderCount:Math.max(Number(customer?.summary?.orderCount||0),linkedOrders.length),
      lifetimeSpend:Math.max(Number(customer?.summary?.lifetimeSpend||0),spend),
      leadCount:Number(customer?.summary?.leadCount||0),
      tags:customer?.summary?.tags||[],
      lastActivity:activityDates.length?activityDates[activityDates.length-1]:''
    },
    orderContext:order?{
      id:order.id,status:order.status||'',paymentStatus:order.paymentStatus||'',total:Number(order.total||0),
      createdAt:order.createdAt||'',tracking:order.tracking||{}
    }:null
  };
}
function customerSupportView(request) {
  return {
    id: request.id,
    orderId: request.orderId || '',
    topic: request.topic,
    subject: request.subject,
    message: request.message,
    status: request.status,
    messages:supportMessages(request),
    adminReply: request.adminReply || '',
    createdAt: request.createdAt,
    updatedAt: request.updatedAt || request.createdAt,
    repliedAt: request.repliedAt || ''
  };
}
app.get('/api/support-requests/mine', auth, (req, res) => {
  const db = readDB();
  res.json((db.supportRequests || []).filter(request => request.userId === req.session.userId).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).map(customerSupportView));
});
app.post('/api/support-requests/:id/reply', auth, async (req,res)=>{
  const db=readDB(),request=(db.supportRequests||[]).find(item=>String(item.id)===String(req.params.id)&&item.userId===req.session.userId);
  if(!request)return res.status(404).json({error:I18n.t('Demande non trouvée')});
  const body=String(req.body.message||'').trim().slice(0,2400);if(body.length<2)return res.status(400).json({error:I18n.t('Ajoutez un message')});
  const user=(db.users||[]).find(item=>item.id===req.session.userId),now=new Date().toISOString();
  request.messages=Array.isArray(request.messages)?request.messages:supportMessages(request);
  request.messages.push({id:`MSG-${Date.now().toString(36).toUpperCase()}-C`,role:'customer',body,at:now,by:user?.email||request.customer?.email||''});
  const previous=request.status||'nouvelle';request.status='nouvelle';request.updatedAt=now;
  request.history=Array.isArray(request.history)?request.history:[];
  request.history.push({type:'customer_reply',from:previous,to:'nouvelle',at:now,by:user?.email||''});
  writeDB(db);
  const emailResult=await sendSupportCustomerReplyAdminEmail(request,body);
  res.json({success:true,request:customerSupportView(request),emailStatus:emailResult.status});
});
app.post('/api/support-requests', auth, async (req, res) => {
  const db = readDB();
  const user = (db.users || []).find(item => item.id === req.session.userId);
  if (!user) return res.status(404).json({ error: I18n.t('Compte non trouvé') });
  const topic = String(req.body.topic || 'autre').trim().toLowerCase();
  const subject = String(req.body.subject || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const message = String(req.body.message || '').trim().slice(0, 2400);
  const orderId = String(req.body.orderId || '').trim().slice(0, 80);
  if (!SUPPORT_TOPICS.includes(topic)) return res.status(400).json({ error: I18n.t('Sujet de demande invalide') });
  if (subject.length < 4) return res.status(400).json({ error: I18n.t('Ajoutez un objet clair à votre demande') });
  if (message.length < 10) return res.status(400).json({ error: I18n.t('Ajoutez quelques détails à votre message') });
  if (orderId && !(db.orders || []).some(order => String(order.id) === orderId && order.userId === user.id)) return res.status(400).json({ error: I18n.t('Commande invalide') });
  const now = new Date().toISOString();
  const request = {
    id: `SUP-${Date.now().toString(36).toUpperCase()}`,
    locale: req.locale,
    userId: user.id,
    customer: { name: user.name, email: user.email },
    orderId,
    topic,
    subject,
    message,
    status: 'nouvelle',
    priority:'normal',
    assignedTo:'',
    adminReply: '',
    messages:[{id:`MSG-${Date.now().toString(36).toUpperCase()}-C`,role:'customer',body:message,at:now,by:user.email}],
    internalNotes:[],
    history:[{type:'created',from:'',to:'nouvelle',at:now,by:user.email}],
    createdAt: now,
    updatedAt: now,
    repliedAt: ''
  };
  db.supportRequests = db.supportRequests || [];
  departmentMail.ensureReference(request);
  db.supportRequests.push(request);
  writeDB(db);
  const [customerEmail, adminEmail] = await Promise.all([
    sendSupportRequestReceiptEmail(request),
    sendSupportRequestAdminEmail(request)
  ]);
  const latest = readDB();
  const saved = (latest.supportRequests || []).find(item => String(item.id) === String(request.id));
  if (saved) {
    saved.emailDelivery = {
      customer:customerEmail.status,
      admin:adminEmail.status,
      recipient:businessEmailAddress(supportEmailChannel(request)),
      sentAt:new Date().toISOString()
    };
    writeDB(latest);
  }
  res.json({ success: true, request: customerSupportView(saved || request), emailStatus:{ customer:customerEmail.status, admin:adminEmail.status } });
});

app.post('/api/stripe/confirm-order', optionalAuth, async (req, res) => {
  try {
    if (!isStripeEnabled()) return res.status(400).json({ error: I18n.t('Stripe n’est pas configuré') });
    const orderId = String(req.body.orderId || '').trim();
    const paymentIntentId = String(req.body.paymentIntentId || '').trim();
    if (!orderId || !paymentIntentId) return res.status(400).json({ error: I18n.t('Commande ou paiement manquant') });
    let db = readDB();
    const order = (db.orders || []).find(o => String(o.id) === orderId);
    if (!order) return res.status(404).json({ error: I18n.t('Commande non trouvée') });
    if (String(order.paymentReference || '') !== paymentIntentId) return res.status(400).json({ error: I18n.t('Paiement non associé à cette commande') });

    const pi = await retrieveStripePaymentIntent(paymentIntentId);
    if (req.session && !getSession(req)) return res.sendStatus(401);
    db = readDB();
    if (!(db.orders || []).some(item => String(item.id) === orderId && String(item.paymentReference) === paymentIntentId)) {
      return res.status(409).json({ error: I18n.t('Paiement non associé à cette commande') });
    }
    const syncedOrder = syncOrderFromStripePaymentIntent(db, pi, 'client-confirm');
    if (!syncedOrder) return res.status(409).json({error:I18n.t('Paiement non associé à cette commande')});
    writeDB(db);
    if (pi.status === 'succeeded' && pi.livemode === true && stripeState.canFulfill(syncedOrder)) {
      void metaConversions.confirmed(req, db.marketingConfig, syncedOrder);
    }
    const delivery = stripeState.canFulfill(syncedOrder) ? await deliverPaidOrderCommunications(syncedOrder.id, 'stripe-confirmation') : { status:'not_paid', tickets:[] };
    const latestDB = readDB();
    const updated = (latestDB.orders || []).find(o => String(o.id) === orderId) || order;
    res.json({ success: true, order: { ...updated, marketingOptIn: undefined, marketingOptInProcessedAt: undefined, marketingOptInRecorded: undefined }, stripeStatus: pi.status, emailStatus:delivery.status, tickets:delivery.tickets });
  } catch (err) {
    console.error('Stripe confirm-order error:', err);
    res.status(500).json({ error: I18n.t('Impossible de confirmer le paiement: ') + err.message });
  }
});

// ========== EVENT TICKETS & EMAIL DELIVERY ==========
const CODE39_PATTERNS = {
  '0':'nnnwwnwnn','1':'wnnwnnnnw','2':'nnwwnnnnw','3':'wnwwnnnnn','4':'nnnwwnnnw','5':'wnnwwnnnn','6':'nnwwwnnnn','7':'nnnwnnwnw','8':'wnnwnnwnn','9':'nnwwnnwnn',
  'A':'wnnnnwnnw','B':'nnwnnwnnw','C':'wnwnnwnnn','D':'nnnnwwnnw','E':'wnnnwwnnn','F':'nnwnwwnnn','G':'nnnnnwwnw','H':'wnnnnwwnn','I':'nnwnnwwnn','J':'nnnnwwwnn',
  'K':'wnnnnnnww','L':'nnwnnnnww','M':'wnwnnnnwn','N':'nnnnwnnww','O':'wnnnwnnwn','P':'nnwnwnnwn','Q':'nnnnnnwww','R':'wnnnnnwwn','S':'nnwnnnwwn','T':'nnnnwnwwn',
  'U':'wwnnnnnnw','V':'nwwnnnnnw','W':'wwwnnnnnn','X':'nwnnwnnnw','Y':'wwnnwnnnn','Z':'nwwnwnnnn','-':'nwnnnnwnw','.':'wwnnnnwnn',' ':'nwwnnnwnn','$':'nwnwnwnnn','/':'nwnwnnnwn','+':'nwnnnwnwn','%':'nnnwnwnwn','*':'nwnnwnwnn'
};
function escapeEmailHTML(value) { return String(value ?? '').replace(/[&<>\"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;'}[char])); }
function normalizePublicUrl() {
  const value = String(process.env.ARTY_PUBLIC_URL || process.env.PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(value) ? value : '';
}
function emailFromAddress() { return String(process.env.EMAIL_FROM || process.env.TICKET_EMAIL_FROM || '').trim(); }
const BUSINESS_EMAILS = {
  info: { env:'EMAIL_INFO', fallback:'info@creationarty.com' },
  contact: { env:'EMAIL_CONTACT', fallback:'contact@creationarty.com' },
  support: { env:'EMAIL_SUPPORT', fallback:'support@creationarty.com' },
  orders: { env:'EMAIL_ORDERS', fallback:'orders@creationarty.com' },
  events: { env:'EMAIL_EVENTS', fallback:'events@creationarty.com' },
  billing:{env:'EMAIL_BILLING',fallback:'billing@creationarty.com'},
  marketing:{env:'EMAIL_MARKETING',fallback:'marketing@creationarty.com'},
  noreply:{env:'EMAIL_NOREPLY',fallback:'noreply@creationarty.com'}
};
function businessEmailAddress(channel = 'info') {
  if(departmentMail.routingEnabled())return departmentMail.address(channel);
  const config = BUSINESS_EMAILS[channel] || BUSINESS_EMAILS.info;
  const configured = String(process.env[config.env] || '').trim().toLowerCase();
  return validEmail(configured) ? configured : config.fallback;
}
function emailReplyToAddress(channel = 'info') {
  if (validEmail(channel)) return String(channel).trim().toLowerCase();
  return businessEmailAddress(channel);
}
function marketingSignupDisclosure() {
  return marketingOptIn.disclosure(process.env.ARTY_POST_EVENT_MAILING_ADDRESS, businessEmailAddress('info'));
}
function transactionalEmailIsConfigured() { return Boolean(process.env.RESEND_API_KEY && emailFromAddress() && normalizePublicUrl()); }
function ticketEmailIsConfigured() { return transactionalEmailIsConfigured(); }
function emailDate(value = new Date()) {
  return new Date(value).toLocaleString(I18n.locale(), { dateStyle:'long', timeStyle:'short', timeZone:process.env.ARTY_TIME_ZONE || 'America/Toronto' });
}
function emailPanel(content, tone = 'neutral') {
  const palettes = {
    teal:{ background:'#eef9fa', border:'#c9e8eb', accent:'#168b9c' },
    orange:{ background:'#fff4e8', border:'#f3d3b3', accent:'#d97328' },
    neutral:{ background:'#f8f5f0', border:'#e9e1d7', accent:'#5e5144' },
    success:{ background:'#edf8f2', border:'#c8e8d5', accent:'#247a4d' }
  };
  const palette = palettes[tone] || palettes.neutral;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border-collapse:separate;border:1px solid ${palette.border};border-radius:16px;background:${palette.background}"><tr><td style="padding:18px 20px;color:${palette.accent};font-size:14px;line-height:1.7">${content}</td></tr></table>`;
}
function emailTextPanel(value, tone = 'neutral') {
  return emailPanel(escapeEmailHTML(value || '').replace(/\n/g,'<br>'), tone);
}
function emailAmountSummary(label, value) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0;border-collapse:separate;border-radius:16px;background:#173f46"><tr><td class="arty-total-label" style="padding:18px 20px;color:#d7f4f5;font-size:13px;font-weight:700;letter-spacing:.3px">${escapeEmailHTML(label)}</td><td class="arty-total-value" align="right" style="padding:18px 20px;color:#ffffff;font-size:20px;font-weight:800;white-space:nowrap">${escapeEmailHTML(value)}</td></tr></table>`;
}
function policyEmailUrl(key,locale=I18n.language()){
  return normalizePublicUrl()+(locale==='en'?'/en':'')+'/legal'+(key?'/'+key:'');
}
function emailShell({ title, intro = '', content = '', ctaLabel = '', ctaUrl = '', footer = I18n.t('Vous recevez ce courriel parce qu’une action a été effectuée sur le site ARTY.'), preheader = '', policy }) {
  const siteUrl = normalizePublicUrl();
  const logoUrl = `${siteUrl}/logoarty.png`;
  const supportEmail = businessEmailAddress('support');
  const preview = escapeEmailHTML(preheader || intro || title);
  if(policy)content+='<p style="font-size:13px"><a href="'+escapeEmailHTML(policyEmailUrl(policy))+'">'+
    legal.t(I18n.language(),'Politiques et demandes d’aide','Policies and help requests')+'</a></p>';
  const action = ctaLabel && ctaUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px auto"><tr><td align="center" bgcolor="#e98136" style="border-radius:999px"><a href="${escapeEmailHTML(ctaUrl)}" style="display:inline-block;padding:14px 26px;color:#ffffff;font-size:14px;font-weight:800;line-height:1;text-decoration:none">${escapeEmailHTML(ctaLabel)}</a></td></tr></table>` : '';
  return I18n.html`<!doctype html>
<html lang="${I18n.language()}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light only">
  <title>${escapeEmailHTML(title)}</title>
  <style>
    body,table,td,a{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table,td{mso-table-lspace:0;mso-table-rspace:0}img{-ms-interpolation-mode:bicubic;border:0;outline:none;text-decoration:none}.arty-copy p{margin:0 0 16px}.arty-copy p:last-child{margin-bottom:0}.arty-copy a{color:#168b9c}.arty-copy strong{color:#332b22}
    @media only screen and (max-width:620px){.arty-shell{width:100%!important}.arty-pad{padding-left:22px!important;padding-right:22px!important}.arty-title{font-size:28px!important}.arty-tagline{display:none!important}.arty-logo{width:104px!important}.arty-footer-links{display:block!important;margin-top:10px!important}.arty-total-label,.arty-total-value{display:block!important;width:auto!important;text-align:left!important;padding-left:18px!important;padding-right:18px!important}.arty-total-label{padding-bottom:4px!important}.arty-total-value{padding-top:4px!important}}
  </style>
</head>
<body style="margin:0;padding:0;background:#f3eee7;font-family:Arial,'Helvetica Neue',sans-serif;color:#332b22">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${preview}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#f3eee7" style="width:100%;background:#f3eee7">
    <tr><td align="center" style="padding:34px 14px">
      <table role="presentation" class="arty-shell" width="680" cellpadding="0" cellspacing="0" style="width:680px;max-width:680px;border-collapse:separate;background:#ffffff;border:1px solid #e7ddd1;border-radius:24px;overflow:hidden;box-shadow:0 18px 48px rgba(51,43,34,.08)">
        <tr><td height="6" style="height:6px;background:#e98136;font-size:0;line-height:0">&nbsp;</td></tr>
        <tr><td class="arty-pad" style="padding:18px 38px;background:#fffdf9">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td valign="middle"><a href="${escapeEmailHTML(siteUrl)}" style="text-decoration:none"><img class="arty-logo" src="${escapeEmailHTML(logoUrl)}" width="118" alt="ARTY Création" style="display:block;width:118px;max-width:100%;height:auto"></a></td>
            <td class="arty-tagline" align="right" valign="middle" style="color:#168b9c;font-size:10px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase">Créez. Partagez. Célébrez.</td>
          </tr></table>
        </td></tr>
        <tr><td class="arty-pad" style="padding:36px 40px 34px;background:#173f46;background-image:linear-gradient(135deg,#173f46 0%,#1c6670 100%);color:#ffffff">
          <div style="margin-bottom:11px;color:#ffc28a;font-size:11px;font-weight:800;letter-spacing:1.8px;text-transform:uppercase">ARTY Création</div>
          <h1 class="arty-title" style="margin:0;color:#ffffff;font-size:34px;line-height:1.18;letter-spacing:-.5px">${escapeEmailHTML(title)}</h1>
          ${intro?`<p style="max-width:560px;margin:13px 0 0;color:#d8eef0;font-size:15px;line-height:1.65">${escapeEmailHTML(intro)}</p>`:''}
        </td></tr>
        <tr><td class="arty-pad" style="padding:34px 40px 38px;background:#ffffff">
          <div class="arty-copy" style="color:#5e5144;font-size:15px;line-height:1.75">${content}</div>
          ${action}
          <div style="margin-top:28px;padding-top:20px;border-top:1px solid #ece4da;color:#7a6e62;font-size:12px;line-height:1.65">${escapeEmailHTML(footer)}</div>
        </td></tr>
        <tr><td class="arty-pad" style="padding:22px 38px;background:#f8f4ee;border-top:1px solid #ece4da">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td valign="top" style="color:#796c5f;font-size:11px;line-height:1.65"><strong style="color:#332b22">ARTY Création</strong><br>Kits créatifs et événements de peinture</td>
            <td class="arty-footer-links" align="right" valign="top" style="color:#796c5f;font-size:11px;line-height:1.65"><a href="${escapeEmailHTML(siteUrl)}" style="color:#168b9c;text-decoration:none">creationarty.com</a><br><a href="mailto:${escapeEmailHTML(supportEmail)}" style="color:#796c5f;text-decoration:none">${escapeEmailHTML(supportEmail)}</a></td>
          </tr></table>
        </td></tr>
      </table>
      <div style="padding:18px 10px 0;color:#94877a;font-size:10px;line-height:1.5">© ${new Date().getFullYear()} ARTY Création</div>
    </td></tr>
  </table>
</body>
</html>`;
}
function sendTransactionalEmail({ to, subject, html, text, attachments, idempotencyKey, replyTo = 'info',sender,headers }) {
  const route=departmentMail.outbound({sender,replyTo,legacyFrom:emailFromAddress(),legacyReplyTo:emailReplyToAddress(replyTo)});
  return sendResendEmail({
    from:route.from,
    to:[String(to || '').trim().toLowerCase()],
    subject,
    html,
    ...(text ? { text } : {}),
    ...(attachments?.length ? {attachments} : {}),
    ...(headers&&departmentMail.routingEnabled()?{headers}:{}),
    ...(route.replyTo ? { reply_to:route.replyTo } : {})
  }, idempotencyKey);
}
function sendStaffAccessInviteEmail(grant, token) {
  const siteUrl = normalizePublicUrl();
  const inviteUrl = `${siteUrl}/api/staff-invite/accept?token=${encodeURIComponent(token)}`;
  return sendTransactionalEmail({
    to:grant.email,
    subject:'ARTY — team invitation',
    idempotencyKey:`staff-invite-${grant.id}-${Date.now()}`,
    sender:'noreply',
    replyTo:'info',
    html:emailShell({
      title:'Join the ARTY team',
      intro:'You have been invited to help manage ARTY.',
      preheader:'Confirm your email to join the ARTY team.',
      content:`<p>Hello ${escapeEmailHTML(grant.name || '')},</p><p>You have been invited to join the ARTY team.</p><p>Confirm this email address and sign in using <strong>${escapeEmailHTML(grant.email)}</strong>. If you need a password, select Forgot password to set one using your mailbox.</p>`,
      ctaLabel:'Join ARTY',
      ctaUrl:inviteUrl,
      footer:'This invitation expires in 7 days. If you were not expecting it, you can ignore this email.'
    })
  });
}
function marketingOptInAcknowledgment() {
  return I18n.html`<p>Votre inscription aux courriels d’Arty Création est confirmée. Vous pouvez vous désabonner à tout moment.</p>`;
}
function sendAccountWelcomeEmail(user, keySuffix = '', subscribed = false) {
  return withLocale(user.locale, () => {

  const profileUrl = `${normalizePublicUrl()}/?lang=${I18n.language()}#/profile`;
  return sendTransactionalEmail({
    to:user.email,
    subject:I18n.t('Bienvenue chez ARTY — votre compte est prêt'),
    idempotencyKey:`account-welcome-${user.id}${keySuffix ? '-' + keySuffix : ''}`,
    sender:'noreply',
    replyTo:'support',
    html:emailShell({
      title:I18n.t('Bienvenue chez ARTY'),
      intro:I18n.t('Votre compte a été créé avec succès.'),
      preheader:I18n.t('Votre compte ARTY est prêt.'),
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(user.name)},</p><p>Vous pouvez maintenant consulter vos commandes, retrouver vos billets et contacter notre équipe depuis votre espace client.</p>${subscribed ? marketingOptInAcknowledgment() : ''}`,
      ctaLabel:I18n.t('Accéder à mon compte'),
      ctaUrl:profileUrl,
      footer:I18n.t('Si vous n’avez pas créé ce compte, répondez à ce courriel pour nous prévenir.')
    })
  });

  });
}
function sendLoginAlertEmail(user) {
  return withLocale(user.locale, () => {

  const resetUrl = `${normalizePublicUrl()}/?lang=${I18n.language()}#/forgot-password`;
  return sendTransactionalEmail({
    to:user.email,
    subject:I18n.t('Nouvelle connexion à votre compte ARTY'),
    idempotencyKey:`login-${user.id}-${Date.now()}`,
    sender:'noreply',
    replyTo:'support',
    html:emailShell({
      title:I18n.t('Nouvelle connexion'),
      intro:I18n.t('Une connexion à votre compte ARTY vient d’être effectuée.'),
      preheader:I18n.t('Alerte de sécurité pour votre compte ARTY.'),
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(user.name)},</p>${emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">Date et heure</strong>${escapeEmailHTML(emailDate())}`,'teal')}<p>Si c’était bien vous, aucune action n’est nécessaire.</p>`,
      ctaLabel:I18n.t('Sécuriser mon compte'),
      ctaUrl:resetUrl,
      footer:I18n.t('Si vous ne reconnaissez pas cette connexion, modifiez immédiatement votre mot de passe.')
    })
  });

  });
}
function sendPasswordResetEmail(user, token) {
  return withLocale(user.locale, () => {

  const resetUrl = `${normalizePublicUrl()}/?lang=${I18n.language()}#/reset-password?token=${encodeURIComponent(token)}`;
  return sendTransactionalEmail({
    to:user.email,
    subject:I18n.t('Réinitialisation de votre mot de passe ARTY'),
    idempotencyKey:`password-reset-${hashToken(token).slice(0,24)}`,
    sender:'noreply',
    replyTo:'support',
    html:emailShell({
      title:I18n.t('Réinitialiser votre mot de passe'),
      intro:I18n.t('Nous avons reçu une demande de nouveau mot de passe.'),
      preheader:I18n.t('Votre lien sécurisé de réinitialisation ARTY.'),
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(user.name)},</p><p>Ce lien est valide pendant <strong>30 minutes</strong> et ne peut être utilisé qu’une seule fois.</p>`,
      ctaLabel:I18n.t('Créer un nouveau mot de passe'),
      ctaUrl:resetUrl,
      footer:I18n.t('Si vous n’avez pas demandé cette modification, ignorez ce courriel. Votre mot de passe actuel restera valide.')
    })
  });

  });
}
function sendPasswordChangedEmail(user) {
  return withLocale(user.locale, () => {

  return sendTransactionalEmail({
    to:user.email,
    subject:I18n.t('Votre mot de passe ARTY a été modifié'),
    idempotencyKey:`password-changed-${user.id}-${Date.now()}`,
    sender:'noreply',
    replyTo:'support',
    html:emailShell({
      title:I18n.t('Mot de passe modifié'),
      intro:I18n.t('La sécurité de votre compte a été mise à jour.'),
      preheader:I18n.t('Confirmation de modification de votre mot de passe ARTY.'),
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(user.name)},</p><p>Votre mot de passe a été modifié le <strong>${escapeEmailHTML(emailDate())}</strong>.</p>`,
      ctaLabel:I18n.t('Accéder au site ARTY'),
      ctaUrl:normalizePublicUrl(),
      footer:I18n.t('Si vous n’avez pas effectué cette modification, répondez immédiatement à ce courriel.')
    })
  });

  });
}
function createTicketCode(db, eventId) {
  const used = new Set((db.bookings || []).flatMap(booking => (booking.tickets || []).map(ticket => ticket.code)));
  let code = '';
  do { code = `ARTY-${eventId}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`; } while (used.has(code));
  return code;
}
function ensureBookingTickets(db, booking) {
  const total = Math.max(1, parseInt(booking.guests) || 1);
  const guestNames = Array.isArray(booking.guestNames) ? booking.guestNames : [];
  const groupTicket = booking.ticketMode === 'group';
  const ticketCount = groupTicket ? 1 : total;
  if (!Array.isArray(booking.tickets)) booking.tickets = [];
  let changed = false;
  while (booking.tickets.length < ticketCount) {
    const position = booking.tickets.length + 1;
    booking.tickets.push({
      id: `TKT-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
      code: createTicketCode(db, booking.eventId),
      guestNumber: position,
      admissions: groupTicket ? total : 1,
      holderName: String(groupTicket ? booking.name : (guestNames[position - 1] || (position === 1 ? booking.name : I18n.msg`Invité ${position} de ${booking.name}`))).trim().slice(0, 120),
      status: 'valid',
      createdAt: booking.bookedAt || new Date().toISOString(),
      checkedInAt: '',
      checkedInBy: ''
    });
    changed = true;
  }
  return changed;
}
function ensureAllBookingTickets(db) {
  let changed = false;
  for (const booking of (db.bookings || [])) if (ensureBookingTickets(db, booking)) changed = true;
  return changed;
}
function findTicketRecord(db, value) {
  const needle = String(value || '').trim().toUpperCase();
  for (const booking of (db.bookings || [])) {
    ensureBookingTickets(db, booking);
    const ticket = (booking.tickets || []).find(item => String(item.id).toUpperCase() === needle || String(item.code).toUpperCase() === needle);
    if (ticket) return { booking, ticket, event: findEventForBooking(db, booking) };
  }
  return null;
}
function ticketBarcodeSVG(rawCode) {
  const code = String(rawCode || '').toUpperCase().replace(/[^0-9A-Z. $/+%-]/g, '').slice(0, 80);
  const encoded = `*${code}*`, narrow = 2, wide = 5, quiet = 18, barHeight = 82;
  let x = quiet, bars = '';
  for (const char of encoded) {
    const pattern = CODE39_PATTERNS[char] || CODE39_PATTERNS['-'];
    for (let index = 0; index < pattern.length; index += 1) {
      const width = pattern[index] === 'w' ? wide : narrow;
      if (index % 2 === 0) bars += `<rect x="${x}" y="10" width="${width}" height="${barHeight}" fill="#17130f"/>`;
      x += width;
    }
    x += narrow;
  }
  const width = x + quiet;
  return I18n.html`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="122" viewBox="0 0 ${width} 122" role="img" aria-label="Billet ${escapeEmailHTML(code)}"><rect width="100%" height="100%" rx="8" fill="#fff"/>${bars}<text x="${width/2}" y="111" text-anchor="middle" font-family="Arial,sans-serif" font-size="12" letter-spacing="1.2" fill="#17130f">${escapeEmailHTML(code)}</text></svg>`;
}
function publicTicketRecord(record) {
  if (!record) return null;
  const { booking, ticket, event } = record;
  return {
    ticket: { id: ticket.id, code: ticket.code, guestNumber: ticket.guestNumber, admissions:Math.max(1,parseInt(ticket.admissions)||1), holderName: ticket.holderName, status: ticket.status, checkedInAt: ticket.checkedInAt || '' },
    booking: { id: booking.id, name: booking.name, guests: booking.guests, status: booking.status, bookedAt: booking.bookedAt },
    event: event ? { translations:event.translations, id: event.id, title: event.title, date: event.date, time: event.time, duration: event.duration, location: event.location, image: event.image, hostNote: event.hostNote, status: event.status } : null
  };
}
function publicBookingView(booking, event) {
  return {
    ...booking,
    emailDelivery: { status: booking.emailDelivery?.status || 'not_sent', sentAt: booking.emailDelivery?.sentAt || '', attempts: booking.emailDelivery?.attempts || 0 },
    tickets: (booking.tickets || []).map(ticket => ({ id: ticket.id, code: ticket.code, guestNumber: ticket.guestNumber, admissions:Math.max(1,parseInt(ticket.admissions)||1), holderName: ticket.holderName, status: ticket.status, createdAt: ticket.createdAt, checkedInAt: ticket.checkedInAt || '' })),
    event: event || null
  };
}
function buildTicketEmailHTML(booking, event) {
  return withLocale(booking.locale, () => {
  event = localizeCatalog(event);

  const publicUrl = normalizePublicUrl();
  const ticketBlocks = (booking.tickets || []).map((ticket, index) => {
    const barcodeUrl = `${publicUrl}/api/tickets/${encodeURIComponent(ticket.code)}/barcode.svg`;
    const ticketUrl = `${publicUrl}/?lang=${I18n.language()}#/ticket/${encodeURIComponent(ticket.code)}`;
    const admissions = Math.max(1, parseInt(ticket.admissions) || 1);
    const ticketLabel = admissions > 1 ? I18n.msg`Accès pour ${admissions} personnes` : (booking.tickets.length > 1 ? I18n.msg`Billet ${index + 1} sur ${booking.tickets.length}` : I18n.t('Accès pour 1 personne'));
    return I18n.html`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border-collapse:separate;border:1px solid #dce9e9;border-radius:18px;background:#fffdf9;overflow:hidden"><tr><td height="5" style="height:5px;background:#e98136;font-size:0;line-height:0">&nbsp;</td></tr><tr><td style="padding:22px"><div style="color:#168b9c;font-size:11px;font-weight:800;letter-spacing:1.3px;text-transform:uppercase">${escapeEmailHTML(ticketLabel)}</div><div style="margin:6px 0 16px;color:#332b22;font-size:19px;font-weight:800">${escapeEmailHTML(ticket.holderName)}</div><a href="${escapeEmailHTML(ticketUrl)}" style="display:block;text-align:center;text-decoration:none"><img src="${escapeEmailHTML(barcodeUrl)}" width="430" style="display:block;width:430px;max-width:100%;height:auto;margin:0 auto" alt="Code-barres du billet ${escapeEmailHTML(ticket.code)}"></a><div style="margin-top:11px;text-align:center;color:#6f6255;font-family:monospace;font-size:12px;letter-spacing:.7px">${escapeEmailHTML(ticket.code)}</div><div style="margin-top:14px;text-align:center"><a href="${escapeEmailHTML(ticketUrl)}" style="color:#168b9c;font-size:12px;font-weight:800;text-decoration:none">Ouvrir ce billet en ligne</a></div></td></tr></table>`;
  }).join('');
  const eventDate = event?.date ? new Date(`${event.date}T00:00:00`).toLocaleDateString(I18n.locale(),{weekday:'long',day:'numeric',month:'long',year:'numeric'}) : I18n.t('Date à confirmer');
  const eventDetails = I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22;font-size:17px">${escapeEmailHTML(event?.title || I18n.t('Événement ARTY'))}</strong><span style="color:#168b9c;font-weight:800">${escapeEmailHTML(eventDate)}</span><br>${escapeEmailHTML(event?.time || I18n.t('Heure à confirmer'))}${event?.location?`<br>${escapeEmailHTML(event.location)}`:''}<br><strong>Accès pour ${Math.max(1,Number(booking.guests)||1)} personne${Number(booking.guests)>1?'s':''}</strong>`;
  return emailShell({
    title:I18n.t('Votre billet est prêt'),
    policy:'public-events',
    intro:I18n.t('Présentez le code-barres à votre arrivée à l’événement.'),
    preheader:I18n.msg`Billet pour ${event?.title || I18n.t('votre événement ARTY')}`,
    content:I18n.html`<p>Bonjour ${escapeEmailHTML(booking.name)},</p>${emailPanel(eventDetails,'teal')}${ticketBlocks}<p style="color:#75695c;font-size:13px">Conservez ce courriel. Chaque code est unique et valide pour le nombre de personnes indiqué sur le billet.</p>`,
    ctaLabel:I18n.t('Voir mes billets'),
    ctaUrl:booking.userId?`${publicUrl}/?lang=${I18n.language()}#/profile`:((booking.tickets||[])[0]?`${publicUrl}/?lang=${I18n.language()}#/ticket/${encodeURIComponent(booking.tickets[0].code)}`:publicUrl),
    footer:I18n.t('Besoin d’aide pour votre billet? Répondez directement à ce courriel et notre équipe événements vous aidera.')
  });

  });
}
function sendResendEmail(payload, idempotencyKey) {
  if (process.env.ARTY_CRM_MAIL_DISABLED === '1') return Promise.resolve({ status:'disabled' });
  if (process.env.ARTY_EMAIL_MODE === 'log') return Promise.resolve({ status: 'sent', id: `log-${Date.now()}` });
  if (!transactionalEmailIsConfigured()) return Promise.resolve({ status: 'not_configured', retryable:false, deliveryUncertain:false, error: I18n.t('Configuration courriel incomplète') });
  const body = JSON.stringify(payload);
  return new Promise(resolve => {
    const request = https.request({ hostname:'api.resend.com', path:'/emails', method:'POST', headers:{ Authorization:`Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(body), 'Idempotency-Key':idempotencyKey } }, response => {
      let data = '';
      response.on('data', chunk => { data += chunk; });
      response.on('end', () => {
        let parsed = {}; try { parsed = JSON.parse(data || '{}'); } catch {}
        if (response.statusCode >= 200 && response.statusCode < 300) resolve({ status:'sent', id:parsed.id || '' });
        else {
          const providerStatus = response.statusCode;
          const retryable = providerStatus >= 500 || [408, 425, 429].includes(providerStatus) || parsed.name === 'concurrent_idempotent_requests';
          const deliveryUncertain = providerStatus >= 500 || [408, 409, 425].includes(providerStatus);
          resolve({ status:'failed', providerStatus, retryable, deliveryUncertain,
            error:String(parsed.message || parsed.error || I18n.msg`Erreur courriel ${providerStatus}`).slice(0,300) });
        }
      });
      response.on('error', error => resolve({ status:'failed', error:error.message }));
      response.on('aborted', () => resolve({ status:'failed', error:'Email provider response interrupted' }));
    });
    request.setTimeout(12000, () => request.destroy(new Error(I18n.t('Délai de livraison dépassé'))));
    request.on('error', error => resolve({ status:'failed', error:String(error.message || I18n.t('Erreur courriel')).slice(0,300) }));
    request.write(body); request.end();
  });
}
async function deliverBookingTickets(booking, event, reason = 'confirmation') {
  const attempt = Number(booking.emailDelivery?.attempts || 0) + 1;
  const result = await withLocale(booking.locale, () => sendTransactionalEmail({
    to: booking.email,
    subject: I18n.msg`Votre billet ARTY — ${localizeCatalog(event)?.title || I18n.t('Événement')}`,
    html: buildTicketEmailHTML(booking, event),
    idempotencyKey:`ticket-${reason}-${booking.id}-${attempt}`,
    replyTo:'events'
  }));
  booking.emailDelivery = { status:result.status, provider:'resend', providerId:result.id || '', error:result.error || '', attempts:attempt, lastAttemptAt:new Date().toISOString(), sentAt:result.status === 'sent' ? new Date().toISOString() : (booking.emailDelivery?.sentAt || '') };
  return result;
}

function eventTicketItems(order) {
  return (order?.items || []).filter(item => item.type === 'event-ticket');
}
function groupEventTicketItems(items) {
  const grouped = new Map();
  for (const item of (items || [])) {
    if (item.type !== 'event-ticket') continue;
    const eventId = Number(item.eventId || item.customData?.eventId);
    if (!eventId) continue;
    if (!grouped.has(eventId)) grouped.set(eventId, { eventId, qty:0, total:0 });
    const group = grouped.get(eventId), qty = Math.max(1, parseInt(item.qty) || 1);
    group.qty += qty;
    group.total += Number(item.lineTotal ?? ((Number(item.price) || 0) * qty)) || 0;
  }
  return [...grouped.values()];
}
function validateEventSeats(db, items) {
  const groups = groupEventTicketItems(items);
  for (const group of groups) {
    const event = (db.events || []).find(item => Number(item.id) === group.eventId);
    if (!eventLifecycle.eventCanAcceptBookings(event)) return { error:I18n.t('Cet événement est terminé ou n’est plus disponible à la réservation') };
    const available = Math.max(0, (parseInt(event.maxSpots) || 0) - (parseInt(event.bookedSpots) || 0));
    if (group.qty > 10) return { error:'Maximum 10 tickets per event per order' };
    if (group.qty > available) return { error:I18n.msg`Il reste seulement ${available} billet${available > 1 ? 's' : ''} pour ${event.title}` };
  }
  return {groups};
}
function reserveEventSeatsForItems(db, items) {
  const { groups, error } = validateEventSeats(db, items);
  if (error) return {error};
  for (const group of groups) {
    const event = (db.events || []).find(item => Number(item.id) === group.eventId);
    event.bookedSpots = (parseInt(event.bookedSpots) || 0) + group.qty;
    event.updatedAt = new Date().toISOString();
  }
  return { success:true, reserved:groups.reduce((sum,group) => sum + group.qty, 0) };
}
function releaseEventSeatsForOrder(db, order) {
  if (!order?.eventSeatsReserved || order.eventSeatsReleased) return false;
  for (const group of groupEventTicketItems(eventTicketItems(order))) {
    const event = (db.events || []).find(item => Number(item.id) === group.eventId);
    if (event) event.bookedSpots = Math.max(0, (parseInt(event.bookedSpots) || 0) - group.qty);
  }
  order.eventSeatsReleased = true;
  order.updatedAt = new Date().toISOString();
  return true;
}
function cancelOrderTicketBookings(db, order) {
  for (const booking of (db.bookings || []).filter(item => String(item.sourceOrderId || '') === String(order.id))) {
    booking.status = 'annulée';
    booking.updatedAt = new Date().toISOString();
    for (const ticket of (booking.tickets || [])) {
      ticket.status = 'cancelled';
      ticket.cancelledAt = booking.updatedAt;
    }
  }
}
function ensurePaidOrderBookings(db, order, {restoreCancelled = false} = {}) {
  if (!stripeState.canFulfill(order)) return [];
  marketingOptIn.completeOrder(db, order);
  db.bookings = db.bookings || [];
  const bookingIds = new Set((order.ticketBookingIds || []).map(String));
  for (const existing of db.bookings.filter(item => String(item.sourceOrderId || '') === String(order.id))) bookingIds.add(String(existing.id));
  for (const group of groupEventTicketItems(eventTicketItems(order))) {
    const existing = db.bookings.find(item => String(item.sourceOrderId || '') === String(order.id) && Number(item.eventId) === group.eventId);
    if (existing) {
      if (restoreCancelled && existing.status === 'annulée' && order.eventSeatsReserved && !order.eventSeatsReleased) {
        for (const ticket of existing.tickets || []) {
          if (ticket.status !== 'cancelled') continue;
          ticket.status = ticket.checkedInAt ? 'checked_in' : 'valid';
          delete ticket.cancelledAt;
        }
        updateBookingAttendanceStatus(existing);
      }
      bookingIds.add(String(existing.id));
      continue;
    }
    const event = (db.events || []).find(item => Number(item.id) === group.eventId);
    if (!event) continue;
    const bookedAt = order.paidAt || new Date().toISOString();
    const booking = {
      id:`BKG-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      sourceOrderId:order.id,
      locale:I18n.normalize(order.locale),
      userId:order.userId || null,
      eventId:group.eventId,
      eventUid:event.uid,
      name:String(order.customer?.name || '').trim(),
      email:String(order.customer?.email || order.guestEmail || '').trim().toLowerCase(),
      phone:String(order.customer?.phone || '').trim(),
      guests:group.qty,
      ticketTypes:eventTicketItems(order).filter(item => Number(item.eventId || item.customData?.eventId) === group.eventId).map(item => ({ id:item.ticketOptionId || item.customData?.ticketOptionId || '', labelFr:item.customData?.ticketOptionLabelFr || '', labelEn:item.customData?.ticketOptionLabelEn || '', price:Number(item.price) || 0, qty:Number(item.qty) || 1 })),
      ticketMode:'group',
      guestNames:[String(order.customer?.name || '').replace(/\s+/g,' ').trim().slice(0,120)],
      notes:'',
      total:money(group.total),
      bookedAt,
      status:'confirmée',
      paymentStatus:'paid',
      emailDelivery:{ status:'pending', attempts:0, sentAt:'', lastAttemptAt:'' },
      tickets:[]
    };
    ensureBookingTickets(db, booking);
    db.bookings.push(booking);
    bookingIds.add(String(booking.id));
  }
  order.ticketBookingIds = [...bookingIds];
  return db.bookings.filter(item => bookingIds.has(String(item.id)));
}

async function deliverPaidOrderTickets(orderId) {
  const initial = paymentTarget(readDB(),'order',orderId);
  if (!stripeState.canFulfill(initial)) return {status:'not_paid',tickets:[]};
  const tickets = [], statuses = [];
  for (const bookingId of initial.ticketBookingIds || []) {
    const result = await deliverPaymentEmail('ticket-order-' + bookingId, (db,reconciling) => {
      const order = paymentTarget(db,'order',orderId);
      const booking = (db.bookings || []).find(item => String(item.id) === String(bookingId));
      const event = findEventForBooking(db,booking);
      if (!booking || !event || (!reconciling && (!stripeState.canFulfill(order) || booking.status === 'annulée'))) return null;
      return {state:booking.emailDelivery,context:{booking,event},save:state => { booking.emailDelivery = state; }};
    }, ({booking,event},key) => withLocale(booking.locale, () => sendTransactionalEmail({
      to:booking.email,subject:I18n.msg`Votre billet ARTY — ${localizeCatalog(event)?.title || I18n.t('Événement')}`,
      html:buildTicketEmailHTML(booking,event),idempotencyKey:key,replyTo:'events'
    })));
    const booking = (readDB().bookings || []).find(item => String(item.id) === String(bookingId));
    if (!booking || booking.status === 'annulée') continue;
    statuses.push(booking.emailDelivery?.status || result.status);
    tickets.push(...(booking.tickets || []).map(ticket => ({
      id:ticket.id,code:ticket.code,admissions:Math.max(1,parseInt(ticket.admissions)||1),holderName:ticket.holderName,bookingId:booking.id,eventId:booking.eventId
    })));
  }
  return {status:statuses.find(status => status !== 'sent') || (statuses.length ? 'sent' : 'not_needed'),tickets};
}
function orderEmailRecipient(order) {
  return String(order?.customer?.email || order?.guestEmail || '').trim().toLowerCase();
}
function orderEmailChannel(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  return items.length && items.every(item => item.type === 'event-ticket') ? 'events' : 'orders';
}
function orderEmailItemsHTML(order) {
  order = localizeOrder(order);
  const rows = (order.items || []).map(item => {
    const qty = Math.max(1, Number(item.qty) || 1);
    const lineTotal = Number(item.lineTotal ?? ((Number(item.price) || 0) * qty));
    const quantityLabel = item.type === 'event-ticket' ? I18n.msg`Accès pour ${qty} personne${qty > 1 ? 's' : ''}` : I18n.msg`Quantité : ${qty}`;
    const detail = item.customData?.kind === 'configured-kit' ? item.customData.selectionLabel :
      (item.customData?.items || []).filter(product => product.canvasTracing).map(product =>
        `${product.name} × ${product.qty} · ${productStorefront.canvasLabel(product.canvasTracing,I18n.language())}`
      ).join(' / ');
    return `<tr><td style="padding:14px 0;border-bottom:1px solid #ece4da;color:#332b22;font-size:14px;line-height:1.5"><strong>${escapeEmailHTML(item.name || I18n.t('Article ARTY'))}</strong><br><span style="color:#7a6e62;font-size:12px">${escapeEmailHTML(quantityLabel)}${detail?` · ${escapeEmailHTML(detail)}`:''}</span></td><td align="right" valign="top" style="padding:14px 0 14px 16px;border-bottom:1px solid #ece4da;color:#332b22;font-size:14px;font-weight:800;white-space:nowrap">${I18n.currency(money(lineTotal).toFixed(2))}</td></tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse">${rows}</table>`;
}
function buildOrderConfirmationEmailHTML(order) {
  return withLocale(order.locale, () => {
  order = localizeOrder(order);

  const address = order.address || {};
  const hasShipping = (order.items || []).some(item => item.type !== 'event-ticket');
  const addressBlock = hasShipping ? emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">Adresse de livraison</strong>${escapeEmailHTML(address.line1 || '')}<br>${escapeEmailHTML([address.city,address.province,address.postal].filter(Boolean).join(', '))}<br>${escapeEmailHTML(address.country || '')}`,'neutral') : '';
  return emailShell({
    title:I18n.t('Commande confirmée'),
    policy:'returns',
    intro:I18n.msg`Votre paiement pour la commande ${order.id} a été confirmé.`,
    preheader:I18n.msg`Confirmation de la commande ${order.id}`,
    content:I18n.html`<p>Bonjour ${escapeEmailHTML(order.customer?.name || I18n.t('Client ARTY'))},</p>${emailPanel(I18n.html`<span style="color:#7a6e62;font-size:12px;text-transform:uppercase;letter-spacing:1px">Numéro de commande</span><br><strong style="color:#332b22;font-size:18px">${escapeEmailHTML(order.id)}</strong>`,'orange')}<div style="margin:20px 0">${orderEmailItemsHTML(order)}</div>${emailAmountSummary(I18n.t('Total payé'),`${I18n.currency(money(order.total).toFixed(2))} CAD`)}${addressBlock}<p>${hasShipping?I18n.t('Nous vous écrirons dès que votre commande sera expédiée.'):I18n.t('Votre billet est envoyé dans un courriel séparé et reste aussi disponible dans votre compte.')}</p>${order.marketingOptInRecorded ? marketingOptInAcknowledgment() : ''}`,
    ctaLabel:order.userId ? I18n.t('Voir mes commandes') : I18n.t('Visiter ARTY'),
    ctaUrl:order.userId ? `${normalizePublicUrl()}/?lang=${I18n.language()}#/profile` : normalizePublicUrl(),
    footer:I18n.msg`Conservez ce courriel comme confirmation de la commande ${order.id}.`
  });

  });
}

function orderDeliveryTarget(db, orderId, field, reconciling) {
  const order = paymentTarget(db,'order',orderId);
  if (!order || (!reconciling && !stripeState.canFulfill(order))) return null;
  return {state:order.emailDelivery?.[field],context:order,save:state => { (order.emailDelivery ||= {})[field] = state; }};
}
async function contractAttachments(agreement,paidAt) {
  if(!agreement)return [];
  const languages=agreement.language==='en' ? ['fr','en'] : ['fr'];
  return Promise.all(languages.map(async language=>({
    filename:'arty-agreement-'+language+'.pdf',
    content:(await agreements.agreementPdf({...agreement,paidAt},language)).toString('base64')
  })));
}
function deliverOrderConfirmation(orderId) {
  return deliverPaymentEmail('order-confirmation-' + orderId, (db,reconciling) => orderDeliveryTarget(db,orderId,'confirmation',reconciling),
    (order,key) => !validEmail(orderEmailRecipient(order)) ? {status:'invalid_email'} : withLocale(order.locale, async () => sendTransactionalEmail({
      to:orderEmailRecipient(order),subject:I18n.msg`Commande ARTY ${order.id} confirmée`,
      html:buildOrderConfirmationEmailHTML(order),attachments:await contractAttachments(order.agreement,order.paidAt),
      idempotencyKey:key,replyTo:orderEmailChannel(order),sender:orderEmailChannel(order)
    })));
}
function orderStatusEmailCopy(status) {
  return {
    'préparation':{ title:I18n.t('Votre commande est en préparation'), intro:I18n.t('Notre équipe prépare maintenant votre commande ARTY.') },
    'expédiée':{ title:I18n.t('Votre commande a été expédiée'), intro:I18n.t('Votre colis est maintenant en route.') },
    'livrée':{ title:I18n.t('Votre commande a été livrée'), intro:I18n.t('Votre commande ARTY est indiquée comme livrée.') },
    'annulée':{ title:I18n.t('Votre commande a été annulée'), intro:I18n.t('Le statut de votre commande a été mis à jour.') },
    'remboursée':{ title:I18n.t('Votre commande a été remboursée'), intro:I18n.t('Le remboursement de votre commande a été enregistré.') }
  }[status] || null;
}
async function deliverOrderStatusEmail(orderId, status, reason = 'status-update') {
  const db = readDB();
  const order = (db.orders || []).find(item => String(item.id) === String(orderId));
  const copy = withLocale(order?.locale, () => orderStatusEmailCopy(status));
  if (!order || !copy || !validEmail(orderEmailRecipient(order))) return { status:'not_needed' };
  const tracking = order.tracking || {};
  const trackingBlock = status === 'expédiée' ? emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">Suivi de livraison</strong>${tracking.carrier?I18n.html`Transporteur : ${escapeEmailHTML(tracking.carrier)}<br>`:''}${tracking.number?I18n.html`Numéro : ${escapeEmailHTML(tracking.number)}<br>`:''}${tracking.estimatedDelivery?I18n.msg`Livraison estimée : ${escapeEmailHTML(tracking.estimatedDelivery)}`:''}`,'teal') : '';
  return withLocale(order.locale, () => sendTransactionalEmail({
    to:orderEmailRecipient(order),
    subject:`${copy.title} — ${order.id}`,
    idempotencyKey:`order-status-${order.id}-${status}-${hashToken(JSON.stringify(tracking)).slice(0,12)}-${order.updatedAt}`,
    replyTo:orderEmailChannel(order),
    html:emailShell({
      title:copy.title,
      intro:copy.intro,
      preheader:I18n.msg`Mise à jour de la commande ${order.id}`,
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(order.customer?.name || I18n.t('Client ARTY'))},</p>${emailPanel(I18n.html`<span style="color:#7a6e62;font-size:12px;text-transform:uppercase;letter-spacing:1px">Commande</span><br><strong style="color:#332b22;font-size:18px">${escapeEmailHTML(order.id)}</strong>`,'orange')}${trackingBlock}`,
      ctaLabel:tracking.url && /^https?:\/\//i.test(tracking.url) ? I18n.t('Suivre mon colis') : (order.userId ? I18n.t('Voir ma commande') : I18n.t('Visiter ARTY')),
      ctaUrl:tracking.url && /^https?:\/\//i.test(tracking.url) ? tracking.url : (order.userId ? `${normalizePublicUrl()}/?lang=${I18n.language()}#/profile` : normalizePublicUrl()),
      footer:I18n.t('Pour toute question, répondez à ce courriel et indiquez votre numéro de commande.')
    })
  }));
}
function buildOrderAdminEmailHTML(order) {
  return withLocale(order.locale, () => {
  order = localizeOrder(order);

  const customer = order.customer || {};
  const address = order.address || {};
  const hasShipping = (order.items || []).some(item => item.type !== 'event-ticket');
  const shipping = hasShipping
    ? emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">Livraison</strong>${escapeEmailHTML(address.line1 || '')}<br>${escapeEmailHTML([address.city,address.province,address.postal].filter(Boolean).join(', '))}<br>${escapeEmailHTML(address.country || '')}${address.notes?I18n.html`<br><br><strong>Instructions :</strong> ${escapeEmailHTML(address.notes)}`:''}`,'neutral')
    : emailPanel(I18n.html('<strong>Commande numérique</strong><br>Billets d’événement, aucune livraison requise.'),'teal');
  return emailShell({
    title:I18n.t('Nouvelle commande payée'),
    intro:I18n.msg`La commande ${order.id} est prête à être traitée.`,
    preheader:I18n.msg`Nouvelle commande payée ${order.id}`,
    content:`${emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">Client</strong>${escapeEmailHTML(customer.name || '')}<br>${escapeEmailHTML(customer.email || order.guestEmail || '')}${customer.phone?`<br>${escapeEmailHTML(customer.phone)}`:''}`,'orange')}<div style="margin:20px 0">${orderEmailItemsHTML(order)}</div>${emailAmountSummary(I18n.t('Total payé'),`${I18n.currency(money(order.total).toFixed(2))} CAD`)}${shipping}`,
    ctaLabel:I18n.t('Ouvrir les commandes'),
    ctaUrl:`${normalizePublicUrl()}/?lang=${I18n.language()}#/admin`,
    footer:I18n.msg`Notification interne ARTY pour la commande ${order.id}.`
  });

  });
}

function deliverOrderAdminNotification(orderId) {
  return deliverPaymentEmail('order-admin-paid-' + orderId, (db,reconciling) => orderDeliveryTarget(db,orderId,'admin',reconciling),
    (order,key) => withLocale(order.locale, () => sendTransactionalEmail({
      to:businessEmailAddress(orderEmailChannel(order)),subject:I18n.msg`Nouvelle commande payée — ${order.id}`,
      html:buildOrderAdminEmailHTML(order),idempotencyKey:key,
      sender:orderEmailChannel(order),
      replyTo:validEmail(orderEmailRecipient(order)) ? orderEmailRecipient(order) : orderEmailChannel(order)
    })));
}
async function deliverPaidOrderCommunications(orderId) {
  const confirmation = await deliverOrderConfirmation(orderId);
  const tickets = await deliverPaidOrderTickets(orderId);
  const admin = await deliverOrderAdminNotification(orderId);
  if (![confirmation.status,tickets.status,admin.status].includes('failed')) mutateDB(db => {
    const order = paymentTarget(db,'order',orderId);
    if (!order?.paymentFollowUpPending) return false;
    order.paymentFollowUpPending = false;
  });
  return {status:tickets.tickets.length ? tickets.status : confirmation.status,
    confirmationStatus:confirmation.status,ticketStatus:tickets.status,adminStatus:admin.status,tickets:tickets.tickets};
}
function supportEmailChannel(request) {
  if(departmentMail.routingEnabled())return departmentMail.channel(request);
  if (request?.source === 'contact' && ['contact','orders','support','events'].includes(request.channel)) return request.channel;
  if (request?.orderId || ['commande','livraison','paiement'].includes(String(request?.topic || '').toLowerCase())) return 'orders';
  if (String(request?.topic || '').toLowerCase() === 'événement') return 'events';
  return 'support';
}
function sendSupportReplyEmail(request,messageId) {
  return withLocale(request.locale, () => {

  return sendTransactionalEmail({
    to:request.customer?.email,
    subject:departmentMail.routingEnabled()?departmentMail.replySubject(request):I18n.msg`Réponse ARTY — ${request.subject}`,
    headers:departmentMail.replyHeaders(request),
    idempotencyKey:`support-reply-${request.id}-${hashToken(messageId||request.adminReply||'').slice(0,16)}`,
    replyTo:supportEmailChannel(request),
    html:emailShell({
      title:I18n.t('Notre équipe vous a répondu'),
      intro:request.subject,
      preheader:I18n.msg`Réponse à votre demande ${request.id}.`,
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(request.customer?.name || I18n.t('Client ARTY'))},</p>${emailTextPanel(request.adminReply,'teal')}`,
      ctaLabel:request.userId != null ? I18n.t('Voir la demande') : '',
      ctaUrl:request.userId != null ? `${normalizePublicUrl()}/?lang=${I18n.language()}#/profile` : '',
      footer:request.userId != null ? I18n.msg`Demande ${request.id}. Vous pouvez répondre à ce courriel ou ouvrir votre compte ARTY.` : I18n.msg`Demande ${request.id}. Vous pouvez répondre directement à ce courriel.`
    })
  });

  });
}
function sendSupportRequestReceiptEmail(request) {
  return withLocale(request.locale, () => {

  return sendTransactionalEmail({
    to:request.customer?.email,
    subject:departmentMail.routingEnabled()?departmentMail.replySubject(request,I18n.msg`Demande reçue — ${request.id}`):I18n.msg`Demande reçue — ${request.id}`,
    idempotencyKey:`support-receipt-${request.id}`,
    replyTo:supportEmailChannel(request),
    html:emailShell({
      title:I18n.t('Votre demande est bien reçue'),
      intro:request.subject,
      preheader:I18n.msg`Confirmation de votre demande ${request.id}.`,
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(request.customer?.name || I18n.t('Client ARTY'))},</p><p>Notre équipe examinera votre message et vous répondra dès que possible.</p>${emailTextPanel(request.message,'neutral')}`,
      ctaLabel:request.userId != null ? I18n.t('Voir mes demandes') : '',
      ctaUrl:request.userId != null ? `${normalizePublicUrl()}/?lang=${I18n.language()}#/profile` : '',
      footer:I18n.msg`Demande ${request.id}. Vous pouvez répondre directement à ce courriel.`
    })
  });

  });
}
function supportSubmittedDetailsHTML(request) {
  const en = I18n.language() === 'en';
  const details = [
    [en ? 'Submitted order reference (unverified)' : 'Référence de commande fournie (non vérifiée)', request.orderReference && !request.orderId ? request.orderReference : ''],
    [en ? 'Preferred date' : 'Date souhaitée', request.eventDate],
    [en ? 'Group size' : 'Nombre de personnes', request.guests]
  ].filter(([,value]) => value);
  return details.length ? emailPanel(details.map(([label,value]) => `<strong>${escapeEmailHTML(label)} :</strong> ${escapeEmailHTML(String(value))}`).join('<br>'), 'neutral') : '';
}
function sendSupportRequestAdminEmail(request) {
  return withLocale(request.locale, () => {

  const channel = supportEmailChannel(request);
  return sendTransactionalEmail({
    to:businessEmailAddress(channel),
    subject:I18n.msg`Nouvelle demande client — ${request.subject}`,
    idempotencyKey:`support-admin-${request.id}`,
    sender:supportEmailChannel(request),
    replyTo:request.customer?.email,
    html:emailShell({
      title:I18n.t('Nouvelle demande client'),
      intro:I18n.msg`${request.customer?.name || I18n.t('Un client')} a contacté ARTY.`,
      preheader:I18n.msg`Nouvelle demande ${request.id} à traiter.`,
      content:`${emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">Client</strong>${escapeEmailHTML(request.customer?.name || '')}<br>${escapeEmailHTML(request.customer?.email || '')}<br><br><strong>Catégorie :</strong> ${escapeEmailHTML(request.topic || 'autre')}${request.orderId?I18n.html`<br><strong>Commande :</strong> ${escapeEmailHTML(request.orderId)}`:''}`,'orange')}${supportSubmittedDetailsHTML(request)}${emailTextPanel(request.message,'neutral')}`,
      ctaLabel:I18n.t('Ouvrir le service client'),
      ctaUrl:`${normalizePublicUrl()}/?lang=${I18n.language()}#/admin`,
      footer:I18n.msg`Demande ${request.id}. Répondez à ce courriel pour écrire directement au client.`
    })
  });

  });
}
function sendSupportCustomerReplyAdminEmail(request,message) {
  return withLocale(request.locale,()=>sendTransactionalEmail({
    to:businessEmailAddress(supportEmailChannel(request)),
    subject:I18n.msg`Client reply — ${request.subject}`,
    idempotencyKey:`support-customer-reply-${request.id}-${hashToken(message||'').slice(0,16)}`,
    sender:supportEmailChannel(request),
    replyTo:request.customer?.email,
    html:emailShell({
      title:I18n.t('Le client a répondu'),
      intro:request.subject,
      preheader:I18n.msg`Nouvelle réponse sur ${request.id}.`,
      content:`${emailPanel(I18n.html`<strong>${escapeEmailHTML(request.customer?.name||'')}</strong><br>${escapeEmailHTML(request.customer?.email||'')}`,'orange')}${emailTextPanel(message,'neutral')}`,
      ctaLabel:I18n.t('Ouvrir le service client'),
      ctaUrl:`${normalizePublicUrl()}/?lang=${I18n.language()}#/admin`,
      footer:I18n.msg`Demande ${request.id}.`
    })
  }));
}

app.post('/api/bookings', optionalAuth, async (req, res) => {
  const db = readDB();
  const { eventId, name, email, phone, guests, notes } = req.body;
  const guestCount = Math.max(1, parseInt(guests) || 1);
  if (!eventId || !name || !email) return res.status(400).json({ error: I18n.t('Nom, courriel et événement requis') });
  if (!validEmail(email)) return res.status(400).json({ error: I18n.t('Courriel invalide') });
  const ev = (db.events || []).find(e => e.id === parseInt(eventId));
  if (!ev) return res.status(404).json({ error: I18n.t('Événement non trouvé') });
  if (!eventLifecycle.eventCanAcceptBookings(ev)) return res.status(400).json({ error: I18n.t('Cet événement est terminé ou n’est plus disponible à la réservation') });
  if (Number(ev.price) > 0) return res.status(402).json({ error: I18n.t('Ajoutez les billets au panier et complétez le paiement pour les recevoir') });
  const booked = parseInt(ev.bookedSpots) || 0;
  const max = parseInt(ev.maxSpots) || 0;
  const spotsLeft = Math.max(0, max - booked);
  if (spotsLeft <= 0) return res.status(400).json({ error: I18n.t('Complet') });
  if (guestCount > spotsLeft) return res.status(400).json({ error: I18n.msg`Il reste seulement ${spotsLeft} place${spotsLeft > 1 ? 's' : ''}` });
  const bookedAt = new Date().toISOString();
  const b = {
    locale:req.locale,
    id: `BKG-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    userId: req.session?.userId || null,
    eventId: parseInt(eventId),
    eventUid: ev.uid || '',
    name: String(name).trim(),
    email: String(email).trim().toLowerCase(),
    phone: String(phone || '').trim(),
    guests: guestCount,
    ticketMode:'group',
    notes: String(notes || '').trim(),
    guestNames:[String(name).replace(/\s+/g,' ').trim().slice(0,120)],
    total: Number(((Number(ev.price) || 0) * guestCount).toFixed(2)),
    bookedAt,
    status: 'confirmée',
    emailDelivery: { status:'pending', attempts:0, sentAt:'', lastAttemptAt:'' },
    tickets: []
  };
  if (!db.bookings) db.bookings = [];
  db.bookings.push(b);
  ensureBookingTickets(db, b);
  ev.bookedSpots = booked + guestCount;
  writeDB(db);
  await deliverBookingTickets(b, ev);
  const latestDB = readDB();
  const savedBooking = (latestDB.bookings || []).find(item => String(item.id) === String(b.id));
  if (savedBooking) { savedBooking.emailDelivery = b.emailDelivery; writeDB(latestDB); }
  res.json({ success: true, booking: publicBookingView(b, ev), emailStatus: b.emailDelivery.status });
});
app.get('/api/bookings/mine', auth, (req, res) => {
  const db = readDB();
  const changed = ensureAllBookingTickets(db); if (changed) writeDB(db);
  res.json((db.bookings || []).filter(b => b.userId === req.session.userId).map(b => publicBookingView(b, findEventForBooking(db, b))).sort((a,b) => new Date(b.bookedAt) - new Date(a.bookedAt)));
});
app.get('/api/tickets/:code', (req, res) => {
  const db = readDB(); const record = findTicketRecord(db, req.params.code);
  if (!record) return res.status(404).json({ error:I18n.t('Billet non trouvé') });
  res.json(publicTicketRecord(record));
});
app.get('/api/tickets/:code/barcode.svg', (req, res) => {
  const db = readDB(); const record = findTicketRecord(db, req.params.code);
  if (!record) return res.status(404).type('text/plain').send(I18n.t('Billet non trouvé'));
  res.set('Cache-Control','private, no-store');
  res.type('image/svg+xml').send(ticketBarcodeSVG(record.ticket.code));
});
function eventRequestPath(value) {
  return ['inventory', 'custom', 'expert'].includes(String(value || '').trim()) ? String(value).trim() : 'expert';
}
function eventRequestPathLabel(value) {
  return { inventory:I18n.t('Kits du catalogue'), custom:I18n.t('Kit personnalisé'), expert:I18n.t('Accompagnement par un expert') }[eventRequestPath(value)];
}
function cleanEventRequestItems(db, rawItems) {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.slice(0, 30).map(raw => {
    const kit = (db.kits || []).find(item => Number(item.id) === Number(raw.kitId));
    const quantity = Math.max(1, Math.min(1000, parseInt(raw.quantity ?? raw.qty) || 1));
    if (!kit || kit.inStock === false) return null;
    return { kitId:kit.id, name:String(kit.name || '').slice(0,160), quantity, image:String(kit.image || '').slice(0,1200) };
  }).filter(Boolean);
}
function cleanEventRequestImage(value) {
  const image = String(value || '');
  return /^data:image\/(png|jpe?g|webp);base64,/i.test(image) && image.length <= 12_000_000 ? image : '';
}
function eventRequestLocation(address, fallback = '') {
  const parts = [address?.line1, address?.city, address?.province, address?.postal].map(value => String(value || '').trim()).filter(Boolean);
  return parts.join(', ') || String(fallback || '').trim();
}
function eventRequestEmailSummary(request) {
  const path = request.quoteProject?legal.t(I18n.language(),'Proposition','Proposal'):eventRequestPathLabel(request.servicePath);
  const selected = (projects.issuedItems(request,I18n.language())||request.inventoryItems || []).map(item => `${escapeEmailHTML(item.name)} × ${item.quantity}`).join('<br>');
  const solution = request.quoteProject?selected:request.servicePath === 'inventory'
    ? (selected || I18n.t('Sélection à confirmer'))
    : request.servicePath === 'custom'
      ? I18n.msg`${escapeEmailHTML(request.customKit?.productLabel || request.customKit?.sizeLabel || I18n.t('Format à confirmer'))} · ${Math.max(1, Number(request.customKit?.quantity) || request.guests || 1)} kit(s)`
      : escapeEmailHTML(request.expertBrief || request.message || I18n.t('Concept à discuter avec le client'));
  return emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22;font-size:17px">${escapeEmailHTML(request.eventType)}</strong>${request.preferredDate ? escapeEmailHTML(request.preferredDate) : I18n.t('Date à confirmer')}${request.eventTime?' · '+escapeEmailHTML(request.eventTime):''} · ${request.guests} personne${request.guests > 1 ? 's' : ''}<br>${escapeEmailHTML(request.location || I18n.t('Lieu à confirmer'))}<br><br><span style="color:#168b9c;font-size:11px;font-weight:800;letter-spacing:1px;text-transform:uppercase">Solution choisie</span><br><strong>${escapeEmailHTML(path)}</strong><br>${solution}`,'teal');
}
function sendEventRequestReceiptEmail(request) {
  return withLocale(request.locale, () => {

  return sendTransactionalEmail({
    to:request.email,
    subject:I18n.msg`Demande d’événement ARTY ${request.reference}`,
    idempotencyKey:`event-request-receipt-${request.id}`,
    replyTo:'events',
    html:emailShell({
      title:I18n.t('Votre demande de devis est reçue'),
      intro:I18n.t('Notre équipe examinera votre projet et communiquera avec vous pour confirmer les détails et le prix.'),
      preheader:I18n.msg`Demande d’événement ${request.reference} reçue.`,
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(request.name)},</p>${eventRequestEmailSummary(request)}<p>Aucun paiement n’a été demandé. Un lien de paiement sécurisé pourra vous être envoyé seulement après votre accord sur le devis.</p>`,
      ctaLabel:I18n.t('Voir les événements ARTY'),
      ctaUrl:`${normalizePublicUrl()}/?lang=${I18n.language()}#/party`,
      footer:I18n.msg`Référence ${request.reference}. Répondez à ce courriel si vous souhaitez ajouter une précision.`
    })
  });

  });
}
function sendEventRequestAdminEmail(request) {
  return withLocale(request.locale, () => {

  const recipient = businessEmailAddress('events');
  if (!validEmail(recipient)) return Promise.resolve({ status:'not_configured' });
  return sendTransactionalEmail({
    to:recipient,
    subject:I18n.msg`Nouvelle demande d’événement — ${request.eventType}`,
    idempotencyKey:`event-request-admin-${request.id}`,
    sender:'events',
    replyTo:request.email,
    html:emailShell({
      title:I18n.t('Nouvelle demande d’événement'),
      intro:I18n.msg`${request.name} souhaite organiser : ${request.eventType}`,
      preheader:I18n.msg`Nouvelle demande ${request.reference} à traiter.`,
      content:`${eventRequestEmailSummary(request)}${emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">Client</strong>${escapeEmailHTML(request.name)}<br>${escapeEmailHTML(request.email)}${request.phone ? `<br>${escapeEmailHTML(request.phone)}` : ''}`,'orange')}`,
      ctaLabel:I18n.t('Ouvrir l’administration'),
      ctaUrl:`${normalizePublicUrl()}/?lang=${I18n.language()}#/admin`,
      footer:I18n.msg`Référence ${request.reference}. Les images et les détails complets sont disponibles dans l’administration ARTY.`
    })
  });

  });
}
async function deliverEventRequestEmails(request) {
  const [customer, admin] = await Promise.all([sendEventRequestReceiptEmail(request), sendEventRequestAdminEmail(request)]);
  return { customer:customer.status, admin:admin.status };
}
function eventQuoteAddress(request,raw={}) {
  const source=raw&&typeof raw==='object'?raw:{},fallback=request?.quoteAddress||request?.address||{};
  return {
    line1:String(source.line1??fallback.line1??'').trim().slice(0,240),
    city:String(source.city??fallback.city??'').trim().slice(0,120),
    province:String(source.province??fallback.province??'').trim().slice(0,80),
    postal:String(source.postal??fallback.postal??'').trim().slice(0,30),
    country:String(source.country??fallback.country??'Canada').trim().slice(0,80)||'Canada'
  };
}
function eventQuotePricing(db,request,body={}) {
  const supplied=Array.isArray(body.quoteLines) ? body.quoteLines : [];
  const quoteLines=supplied.slice(0,30).map(line=>{
    const name=legal.text(line?.description,250),en=legal.text(line?.descriptionEn,250);
    const qty=Number(line?.quantity),unitPrice=Number(line?.unitPrice);
    if(!name||!Number.isInteger(qty)||qty<1||qty>1000||!Number.isFinite(unitPrice)||unitPrice<0||unitPrice>10000)return null;
    return {name,en,qty,unitPrice:money(unitPrice),lineTotal:money(qty*money(unitPrice))};
  });
  if(supplied.length>30||quoteLines.some(line=>!line))return {error:I18n.t('Vérifiez les lignes du devis.')};
  const subtotal=quoteLines.length?money(quoteLines.reduce((sum,line)=>sum+line.lineTotal,0)):
    money(Math.max(0,Number(body.quoteSubtotal??request.quoteSubtotal??body.quoteAmount??request.quoteAmount)||0));
  const quoteDiscount=money(Math.min(subtotal,Math.max(0,Number(body.quoteDiscount||0)||0)));
  const shipping=money(Math.max(0,Number(body.quoteShipping??request.quoteShipping??0)||0));
  const address=eventQuoteAddress(request,body.quoteAddress||body.address||{});
  const taxableBase=money(subtotal-quoteDiscount+shipping);
  if(!Number.isFinite(taxableBase)||taxableBase>999999.99)return {error:I18n.t('Prix invalide')};
  const taxes=commerceCore.calculateTaxes(db.commerceConfig,taxableBase,address);
  return {
    quoteSubtotal:subtotal,quoteLines,quoteDiscount,quoteShipping:shipping,quoteTaxTotal:money(taxes.taxTotal||0),
    quoteTaxLines:Array.isArray(taxes.taxLines)?taxes.taxLines:[],quoteTaxProvince:taxes.taxProvince||'',
    quoteTaxRate:Number(taxes.taxRate||0),quoteAmount:money(taxableBase+Number(taxes.taxTotal||0)),quoteAddress:address
  };
}
function applyEventQuotePricing(request,pricing) {
  Object.assign(request,pricing);
  request.address={...(request.address||{}),...(pricing.quoteAddress||{})};
  request.location=eventRequestLocation(request.address,request.location);
  return request;
}
function publicEventQuoteView(request) {
  const customKit = request.customKit || {};
  const snapshot=request.quoteAgreement?.snapshot || request.quoteSnapshot;
  return {
    quoteExpiresAt:request.paymentLinkExpiresAt || '',
    agreementLanguage:request.quoteAgreement?.language || '',
    proposalSummary:snapshot ? {
      name:snapshot.event?.name || request.eventType || '',
      date:snapshot.event?.date || '',
      time:snapshot.event?.time || '',
      venue:snapshot.event?.venue || '',
      guests:snapshot.event?.participants || 0,
      duration:snapshot.event?.duration || '',
      customer:snapshot.customer?.name || '',
      company:snapshot.customer?.company || '',
      email:snapshot.merchant?.email || businessEmailAddress('info'),
      phone:snapshot.merchant?.phone || '',
      expiresAt:snapshot.expiresAt || request.paymentLinkExpiresAt || ''
    } : null,
    quoteDiscount:money(request.quoteDiscount || 0),
    reference:request.reference,
    revision:request.quoteRevision || null,
    agreementStage:request.quoteStage || 'legacy',
    acceptedAt:request.quoteAgreement?.acceptedAt || '',
    confirmedAt:request.quoteConfirmedAt || '',
    eventName:request.eventType,
    preferredDate:request.preferredDate || '',
    eventTime:request.eventTime || '',
    guests:request.guests || 0,
    location:request.location || '',
    servicePath:request.quoteProject?'proposal':request.servicePath || 'expert',
    servicePathLabel:request.quoteProject?legal.t(I18n.language(),'Proposition','Proposal'):eventRequestPathLabel(request.servicePath),
    inventoryItems:projects.issuedItems(request,I18n.language())||(request.inventoryItems || []).map(item => ({ name:item.name, quantity:item.quantity, image:item.image || '' })),
    customKit:!request.quoteProject&&request.servicePath === 'custom' ? { productLabel:customKit.productLabel || '', sizeLabel:customKit.sizeLabel || '', orientation:customKit.orientation || '', quantity:customKit.quantity || request.guests || 1, notes:customKit.notes || '' } : null,
    expertBrief:!request.quoteProject&&request.servicePath === 'expert' ? request.expertBrief || '' : '',
    quoteDescription:request.quoteDescription || '',
    quoteSubtotal:money(request.quoteSubtotal ?? request.quoteAmount ?? 0),
    quoteShipping:money(request.quoteShipping || 0),
    quoteTaxTotal:money(request.quoteTaxTotal || 0),
    quoteTaxLines:Array.isArray(request.quoteTaxLines)?request.quoteTaxLines:[],
    quoteTaxProvince:request.quoteTaxProvince||'',
    quoteAmount:money(request.quoteAmount || 0),
    quoteRefundedTotal:money(request.quoteRefundedTotal||0),
    quoteRefundPendingTotal:money(request.quoteRefundPendingTotal||0),
    quoteNetPaid:money(request.quoteNetPaid??Math.max(0,Number(request.paymentAmountReceived||request.quoteAmount||0)-Number(request.quoteRefundedTotal||0))),
    quoteRefundStatus:request.quoteRefundStatus||'none',
    refunds:(request.quoteRefunds||[]).filter(refund=>['succeeded','pending','requires_action'].includes(String(refund.providerStatus||refund.status||''))).map(refund=>({id:refund.id,amount:money(refund.amount),reason:refund.reason||'',status:refund.providerStatus||refund.status||'',createdAt:refund.createdAt||'',completedAt:refund.completedAt||''})),
    address:eventQuoteAddress(request),
    status:request.quoteRefundStatus==='refunded'?'remboursée':request.quotePaymentStatus==='paid'?'payée':(request.status || 'nouvelle'),
    paymentStatus:request.quotePaymentStatus || 'not_created',
    paidAt:request.quotePaidAt || ''
  };
}
function findEventRequestByPaymentToken(db, token) {
  const candidate = hashToken(String(token || ''));
  return (db.eventRequests || []).find(request => request.paymentTokenHash && request.paymentTokenHash === candidate) || null;
}
function eventQuoteTokenIsValid(request) {
  if (!request?.paymentTokenHash) return false;
  if (!request.paymentLinkExpiresAt) return true;
  return new Date(request.paymentLinkExpiresAt).getTime() > Date.now();
}
function createStripePaymentIntentForEventQuote(request) {
  return withLocale(request.locale, () => stripeRequest('POST', '/v1/payment_intents', {
    amount:stripeAmountCents(request.quoteAmount),
    currency:'cad',
    'automatic_payment_methods[enabled]':'true',
    description:I18n.msg`Devis événement ARTY ${request.reference}`,
    'metadata[eventRequestId]':String(request.id),
    'metadata[eventRequestReference]':request.reference || '',
    'metadata[quoteSetupKey]':request.quotePaymentSetup.key,
    'metadata[source]':'arty-event-quote'
  }, {'Idempotency-Key':'arty-event-quote-' + request.quotePaymentSetup.key}));
}

function eventMatchesIntent(request, intent) {
  if (request.crmTestQuote && intent.livemode !== false) return false;
  if(request.crmQuotePaymentEnvironment&&
    (typeof intent.livemode!=='boolean'||!crmEventModeMatches(request,intent.livemode?'live':'test')))return false;
  return stripeState.validIntent(intent,{
    reference:request.paymentReference,amount:request.quoteAmount,ownerKey:'eventRequestId',ownerId:request.id,
    allowUnlinked:Boolean(request.quotePaymentSetup && intent.metadata?.quoteSetupKey === request.quotePaymentSetup.key)
  });
}

function syncEventRequestFromStripePaymentIntent(db, intent, source = 'stripe', eventCreated = 0) {
  if (!intent?.id) return null;
  const request = (db.eventRequests || []).find(item => item.paymentReference === intent.id) ||
    (db.eventRequests || []).find(item => !item.paymentReference && String(item.id) === String(intent.metadata?.eventRequestId));
  if (!request || !eventMatchesIntent(request,intent)) return null;
  request.paymentReference = intent.id;
  if (request.quotePaidAt) return request;
  request.paymentLastSyncedAt = new Date().toISOString();
  request.paymentLastSource = source;
  if (intent.status === 'succeeded') {
    request.quotePaidAt = request.paymentLastSyncedAt;
    request.paymentAmountReceived = intent.amount_received / 100;
    const closed = request.status === 'fermée';
    request.quotePaymentStatus = 'paid';
    if (request.quoteRevision) request.quoteStage='fully_paid';
    if (closed) request.paymentResolution = {required:true,reason:'event_closed',at:request.paymentLastSyncedAt};
    else {
      request.status = 'payée';
      crmCore.syncEventWorkflow(db, request.id, 'payment_succeeded', 'system:' + source);
    }
    recomputeEventQuoteRefundState(request,'system:' + source);
  } else if ((!eventCreated || eventCreated >= (request.paymentLastEventCreated || 0)) &&
    (request.quotePaymentStatus !== 'cancelled' || intent.status === 'canceled')) {
    request.paymentLastEventCreated = eventCreated || request.paymentLastEventCreated || 0;
    request.quotePaymentStatus = intent.status === 'processing' ? 'processing' : intent.status === 'canceled' ? 'cancelled' : intent.last_payment_error ? 'failed' : 'pending';
    if (['processing','requires_payment_method','requires_action','requires_confirmation'].includes(intent.status) && request.status !== 'fermée') {
      crmCore.syncEventWorkflow(db,request.id,'payment_pending','system:' + source);
    }
  }
  request.updatedAt = new Date().toISOString();
  return request;
}
function syncEventRequestCalendar(requestId) {
  return require('./crm-calendar-sync').sync({kind:'event',id:requestId,read:readDB,write:writeDB});
}

function eventQuoteEmailBreakdown(request,paid=false) {
  const subtotal=money(request.quoteSubtotal??request.quoteAmount??0),shipping=money(request.quoteShipping||0),taxLines=Array.isArray(request.quoteTaxLines)?request.quoteTaxLines:[];
  return `${emailAmountSummary(I18n.t('Sous-total'),`${I18n.currency(subtotal.toFixed(2))} CAD`)}${Number(request.quoteDiscount)>0?emailAmountSummary(legal.t(request.locale,'Rabais','Discount'),`− ${I18n.currency(money(request.quoteDiscount).toFixed(2))} CAD`):''}${shipping?emailAmountSummary(I18n.t('Livraison / déplacement'),`${I18n.currency(shipping.toFixed(2))} CAD`):''}${taxLines.map(line=>emailAmountSummary(`${line.label} ${line.rate}%`,`${I18n.currency(money(line.amount).toFixed(2))} CAD`)).join('')}${emailAmountSummary(paid?I18n.t('Total payé'):I18n.t('Total à payer'),`${I18n.currency(money(request.quoteAmount).toFixed(2))} CAD`)}`;
}
function sendEventQuotePaymentLinkEmail(request, resendKey = '') {
  return withLocale(request.locale, async () => {

  return sendTransactionalEmail({
    to:request.email,
    subject:request.quoteRevision>1?
      legal.t(request.locale,'Devis révisé — ','Revised quote — ')+request.reference+' · '+request.quoteRevision:
      I18n.msg`Votre devis ARTY est prêt — ${request.reference}`,
    attachments:request.quoteSnapshot?await contractAttachments({reference:request.reference,language:request.locale,snapshot:request.quoteSnapshot}):[],
    idempotencyKey:`event-quote-link-${request.id}-r${request.quoteRevision||1}-${hashToken(request.paymentLinkUrl || '').slice(0,16)}${resendKey}`,
    replyTo:'events',
    html:emailShell({
      title:I18n.t('Votre devis personnalisé est prêt'),
      policy:'private-events',
      intro:I18n.msg`Nous avons préparé votre proposition pour ${request.eventType}.`,
      preheader:I18n.msg`Votre devis ${request.reference} est prêt.`,
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(request.name)},</p>${eventRequestEmailSummary(request)}${request.quoteDescription ? emailTextPanel(request.quoteDescription,'neutral') : ''}${eventQuoteEmailBreakdown(request)}<p>${legal.t(request.locale,'Consultez la proposition et ses modalités avant de l’accepter et de payer.',
        'Review the proposal and its terms before accepting and paying.')}</p>`,
      ctaLabel:legal.t(request.locale,'Consulter et accepter le devis','Review and accept proposal'),
      ctaUrl:request.paymentLinkUrl,
      footer:I18n.msg`Référence ${request.reference}. Le lien est personnel et expire le ${new Date(request.paymentLinkExpiresAt).toLocaleDateString(I18n.locale())}.`
    })
  });

  });
}
function sendEventQuotePaidEmail(request) {
  return withLocale(request.locale, async () => {

  return sendTransactionalEmail({
    to:request.email,
    subject:I18n.msg`Paiement reçu — devis ${request.reference}`,
    idempotencyKey:`event-quote-paid-${request.id}`,
    sender:'billing',
    replyTo:'events',
    attachments:request.quoteAgreement?await contractAttachments(eventAgreementDocument(request),request.quotePaidAt):[],
    html:emailShell({
      title:I18n.t('Paiement reçu'),
      intro:legal.t(request.locale,'Votre paiement a été reçu. Notre équipe confirmera les détails de l’événement.',
        'Your payment was received. Our team will confirm the event details.'),
      preheader:I18n.msg`Paiement confirmé pour ${request.reference}.`,
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(request.name)},</p>${eventQuoteEmailBreakdown(request,true)}${emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">${escapeEmailHTML(request.eventType)}</strong>Référence ${escapeEmailHTML(request.reference)}`,'success')}<p>Notre équipe communiquera avec vous pour finaliser la production, la livraison et les détails de l’événement.</p>`,
      ctaLabel:legal.t(request.locale,'Consulter mon compte','View my account'),
      ctaUrl:`${normalizePublicUrl()}/?lang=${I18n.language()}#/profile`,
      footer:I18n.msg`Confirmation de paiement pour la demande ${request.reference}.`
    })
  });

  });
}

function deliverEventQuotePaidEmail(requestId) {
  return deliverPaymentEmail('event-payment-' + requestId, (db,reconciling) => {
    const event = paymentTarget(db,'event',requestId);
    if (!event || (!reconciling && (event.quotePaymentStatus !== 'paid' || event.paymentResolution?.required))) return null;
    return {state:event.paidEmailDelivery,context:event,save:state => {event.paidEmailDelivery = state;}};
  }, sendEventQuotePaidEmail);
}
function sendEventQuoteRefundEmail(request,refund){
  return withLocale(request.locale,()=>sendTransactionalEmail({
    to:request.email,
    subject:I18n.msg`Remboursement ARTY — ${request.reference}`,
    idempotencyKey:`event-refund-${request.id}-${refund.id}`,
    sender:'billing',
    replyTo:'events',
    html:emailShell({
      title:I18n.t('Remboursement confirmé'),
      intro:I18n.msg`Un remboursement de ${I18n.currency(money(refund.amount).toFixed(2))} CAD a été effectué.`,
      preheader:I18n.msg`Remboursement confirmé pour ${request.reference}.`,
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(request.name)},</p>${emailAmountSummary(I18n.t('Montant remboursé'),`${I18n.currency(money(refund.amount).toFixed(2))} CAD`)}${emailAmountSummary(I18n.t('Montant net payé'),`${I18n.currency(money(request.quoteNetPaid||0).toFixed(2))} CAD`)}${emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">${escapeEmailHTML(request.eventType)}</strong>Référence ${escapeEmailHTML(request.reference)}`,'teal')}<p>Le remboursement a été envoyé au mode de paiement original utilisé avec Stripe. Le délai d’apparition dépend de votre institution financière.</p>`,
      ctaLabel:I18n.t('Voir mon compte ARTY'),
      ctaUrl:`${normalizePublicUrl()}/?lang=${I18n.language()}#/profile`,
      footer:I18n.msg`Remboursement ${refund.id} pour la demande ${request.reference}.`
    })
  }));
}

function deliverEventQuoteRefundEmail(requestId, refundId) {
  return deliverPaymentEmail('event-refund-' + requestId + '-' + refundId, db => {
    const request = paymentTarget(db,'event',requestId);
    const refund = (request?.quoteRefunds || []).find(item => item.id === refundId);
    if (!refund || refundStatus(refund) !== 'succeeded') return null;
    return {state:refund.emailDelivery,context:{request,refund},save:state => {refund.emailDelivery = state;}};
  }, ({request,refund}) => sendEventQuoteRefundEmail(request,refund));
}
app.post('/api/event-requests', optionalAuth, async (req, res) => {
  const db = readDB();
  const body = req.body || {};
  const name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const email = String(body.email || '').trim().toLowerCase().slice(0, 240);
  const phone = String(body.phone || '').trim().slice(0, 80);
  const eventName = String(body.eventName || body.eventType || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  const preferredDate = String(body.preferredDate || '').trim().slice(0, 20);
  const eventTime = String(body.eventTime || '').trim().slice(0, 20);
  const guests = Math.max(1, Math.min(1000, parseInt(body.guests) || 0));
  const address = {
    line1:String(body.address?.line1 || body.location || '').trim().slice(0, 240),
    city:String(body.address?.city || '').trim().slice(0, 120),
    province:String(body.address?.province || '').trim().slice(0, 80),
    postal:String(body.address?.postal || '').trim().slice(0, 30),
    country:String(body.address?.country || 'Canada').trim().slice(0, 80)
  };
  const servicePath = eventRequestPath(body.servicePath);
  const offeringId=typeof body.offeringId==='string'?body.offeringId.trim():'';
  const offering=offeringId?require('./event-offerings-catalog').find(offeringId):null;
  if(offeringId&&!offering)return res.status(400).json({error:req.locale==='en'?'Unknown event activity.':'Activité événementielle inconnue.'});
  const offeringTitle=offering?(req.locale==='en'?offering.translations.en.title:offering.title):'';
  const offeringNote=offering?(req.locale==='en'?'Selected activity: ':'Activité choisie : ')+offeringTitle:'';
  if (!name || !validEmail(email) || !eventName || !guests || !address.line1) return res.status(400).json({ error:I18n.t('Nom, courriel, événement, nombre d’invités et adresse requis') });
  const inventoryItems = servicePath === 'inventory' ? cleanEventRequestItems(db, body.inventoryItems) : [];
  if (servicePath === 'inventory' && !inventoryItems.length) return res.status(400).json({ error:I18n.t('Choisissez au moins un kit du catalogue') });
  const rawCustom = body.customKit && typeof body.customKit === 'object' ? body.customKit : {};
  const customKit = servicePath === 'custom' ? {
    size:String(rawCustom.size || '').trim().slice(0, 40),
    sizeLabel:String(rawCustom.sizeLabel || '').trim().slice(0, 100),
    productType:['canvas','bag'].includes(String(rawCustom.productType || '')) ? String(rawCustom.productType) : 'canvas',
    productLabel:String(rawCustom.productLabel || rawCustom.sizeLabel || '').trim().slice(0, 140),
    orientation:String(rawCustom.orientation || '').trim().slice(0, 40),
    quantity:Math.max(1, Math.min(1000, parseInt(rawCustom.quantity) || guests)),
    notes:String(rawCustom.notes || '').trim().slice(0, 1800),
    imageCount:Math.max(0, Math.min(6, parseInt(rawCustom.imageCount) || 0)),
    textCount:Math.max(0, Math.min(50, parseInt(rawCustom.textCount) || 0)),
    elementCount:Math.max(1, Math.min(100, parseInt(rawCustom.elementCount) || 1)),
    paintedPreview:cleanEventRequestImage(rawCustom.paintedPreview),
    sourceImage:cleanEventRequestImage(rawCustom.sourceImage),
    traceImage:cleanEventRequestImage(rawCustom.traceImage)
  } : null;
  if (servicePath === 'custom' && (!customKit.sourceImage || !customKit.traceImage)) return res.status(400).json({ error:I18n.t('Terminez la création personnalisée dans le Studio ARTY') });
  const expertBrief = servicePath === 'expert' ? String(body.expertBrief || body.message || '').trim().slice(0, 3000) : '';
  if (servicePath === 'expert' && expertBrief.length < 10) return res.status(400).json({ error:I18n.t('Décrivez brièvement le concept que vous souhaitez créer') });
  const id = Date.now();
  const request = {
    id,
    reference:`EVT-${id.toString(36).toUpperCase()}`,
    userId:req.session?.userId||null,
    locale:req.locale,
    name,
    email,
    phone,
    eventType:eventName,
    ...(offering?{offeringId:offering.id,offeringTitle}:{}),
    preferredDate,
    eventTime,
    guests,
    address,
    location:eventRequestLocation(address, body.location),
    servicePath,
    inventoryItems,
    customKit,
    expertBrief,
    message:[offeringNote,String(body.notes || body.message || '').trim()].filter(Boolean).join('\n\n').slice(0,3000),
    contactPreference:['email','phone'].includes(body.contactPreference) ? body.contactPreference : 'email',
    marketingAttribution: privacyConsent.attribution(req,marketingCore,body.marketingAttribution),
    status:'nouvelle',
    adminNote:'',
    quoteAmount:0,
    quoteDescription:'',
    quotePaymentStatus:'not_created',
    createdAt:new Date().toISOString(),
    updatedAt:new Date().toISOString()
  };
  db.eventRequests = db.eventRequests || [];
  db.eventRequests.push(request);
  crmCore.syncEventWorkflow(db, request.id, 'request_created', 'system:event-request');
  writeDB(db);
  const metaEventId = metaConversions.acceptedLead(req, db.marketingConfig);
  const delivery = await deliverEventRequestEmails(request);
  res.json({ success:true, reference:request.reference, emailStatus:delivery.customer, metaEventId });
});

// Return the existing secure link only to the verified owner, never in the account listing.
function profileEventQuotePath(request) {
  if(!eventQuoteTokenIsValid(request)||request.status==='fermée')return '';
  try {
    const hash=new URL(String(request.paymentLinkUrl||''),'https://example.invalid').hash;
    const match=/^#\/event-quote\/([a-zA-Z0-9_-]{16,160})$/.exec(hash);
    return match&&hashToken(match[1])===request.paymentTokenHash?'#/event-quote/'+match[1]:'';
  }catch{return '';}
}
// An unexpired, unaccepted offer may be revised at the same secure URL.
function reusableEventQuoteToken(request,mode) {
  if(!request.quoteRevision||!request.quoteSnapshot||!request.paymentLinkExpiresAt||
    !['sent','viewed','modification_requested'].includes(request.quoteStage)||
    request.quotePaymentStatus!=='ready'||request.quoteAgreement||request.quotePaidAt||
    request.paymentReference||request.quotePaymentSetup||request.quoteConfirmedAt||
    !mode||request.crmQuotePaymentEnvironment!==mode)return '';
  const path=profileEventQuotePath(request);
  return path?path.slice('#/event-quote/'.length):'';
}
function ownedVerifiedEventRequest(req) {
  const db=readDB(),user=(db.users||[]).find(row=>row.id===req.session.userId);
  if(!ownsMailbox(user))return null;
  return (db.eventRequests||[]).find(row=>String(row.id)===String(req.params.id)&&row.userId===user.id)||null;
}
function eventAgreementDocument(request) {
  const record=request.quoteAgreement||(request.quoteSnapshot?{reference:request.reference,snapshot:request.quoteSnapshot}:null);
  if(!record)return null;
  return {...record,paidAt:request.quotePaidAt||'',
    ...(request.quotePaidAt?{eventPaymentSummary:{
      received:money(request.paymentAmountReceived??request.quoteAmount??0),
      refunded:money(request.quoteRefundedTotal||0),
      pending:money(request.quoteRefundPendingTotal||0),
      net:money(request.quoteNetPaid??Math.max(0,Number(request.paymentAmountReceived??request.quoteAmount??0)-Number(request.quoteRefundedTotal||0)))
    }}:{})};
}
app.get('/api/event-requests/:id/quote-link',auth,(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  const request=ownedVerifiedEventRequest(req),path=request&&profileEventQuotePath(request);
  if(!path)return res.sendStatus(404);
  res.json({path});
});
app.get('/api/event-requests/:id/agreement.pdf',auth,async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  const request=ownedVerifiedEventRequest(req),document=request&&eventAgreementDocument(request);
  if(!document)return res.sendStatus(404);
  try{
    const language=document.language||I18n.normalize(req.query.lang||req.locale);
    const bytes=await agreements.agreementPdf(document,language);
    res.type('application/pdf').attachment('arty-event-agreement.pdf').send(bytes);
  }catch{res.sendStatus(500);}
});
app.get('/api/event-requests/mine',auth,async(req,res)=>{
  const db=readDB(),user=db.users.find(item=>item.id===req.session.userId);
  if (ownsMailbox(user) && (db.eventRequests||[]).some(item=>!item.userId && String(item.email||'').trim().toLowerCase()===String(user.email).toLowerCase())) { verifyMailbox(db,user); writeDB(db); }
  const mine=(db.eventRequests||[]).filter(item=>item.userId===req.session.userId);
  for (const item of mine) await syncPendingEventRefunds(item);
  const session = getSession(req);
  if (!session?.userId || session.userId !== user.id) return res.sendStatus(401);
  const owned = (readDB().eventRequests || []).filter(item => item.userId === session.userId);
  const verified=ownsMailbox(user);
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  const rows=owned.sort((a,b)=>new Date(b.updatedAt||b.createdAt)-new Date(a.updatedAt||a.createdAt)).map(item=>({
    quoteLinkAvailable:verified && Boolean(profileEventQuotePath(item)),
    quoteDocumentAvailable:verified && Boolean(item.quoteAgreement || item.quoteSnapshot),
    agreementStage:item.quoteStage || '',
    revision:item.quoteRevision || null,
    acceptedAt:item.quoteAgreement?.acceptedAt || '',
    confirmedAt:item.quoteConfirmedAt || '',
    quoteExpiresAt:item.paymentLinkExpiresAt || '',
    quoteDiscount:money(item.quoteDiscount || 0),
    id:item.id,reference:item.reference||'',eventType:item.eventType||'',preferredDate:item.preferredDate||'',eventTime:item.eventTime||'',
    guests:Number(item.guests||0),location:item.location||'',address:eventQuoteAddress(item),servicePath:item.quoteProject?'proposal':item.servicePath||'expert',
    servicePathLabel:item.quoteProject?legal.t(I18n.language(),'Proposition','Proposal'):eventRequestPathLabel(item.servicePath),inventoryItems:projects.issuedItems(item,I18n.language())||(item.inventoryItems||[]).map(x=>({name:x.name,quantity:x.quantity,image:x.image||''})),
    customKit:!item.quoteProject&&item.customKit?{productLabel:item.customKit.productLabel||'',sizeLabel:item.customKit.sizeLabel||'',orientation:item.customKit.orientation||'',quantity:item.customKit.quantity||item.guests||1,notes:item.customKit.notes||'',paintedPreview:item.customKit.paintedPreview||''}:null,
    expertBrief:item.quoteProject?'':item.expertBrief||'',message:item.message||'',quoteDescription:item.quoteDescription||'',
    quoteSubtotal:money(item.quoteSubtotal??item.quoteAmount??0),quoteShipping:money(item.quoteShipping||0),quoteTaxTotal:money(item.quoteTaxTotal||0),
    quoteTaxLines:Array.isArray(item.quoteTaxLines)?item.quoteTaxLines:[],quoteAmount:money(item.quoteAmount||0),
    quoteRefundedTotal:money(item.quoteRefundedTotal||0),quoteRefundPendingTotal:money(item.quoteRefundPendingTotal||0),quoteNetPaid:money(item.quoteNetPaid??Math.max(0,Number(item.paymentAmountReceived||item.quoteAmount||0)-Number(item.quoteRefundedTotal||0))),
    quoteRefundStatus:item.quoteRefundStatus||'none',refunds:(item.quoteRefunds||[]).filter(refund=>['succeeded','pending','requires_action'].includes(String(refund.providerStatus||refund.status||''))).map(refund=>({id:refund.id,amount:money(refund.amount),reason:refund.reason||'',status:refund.providerStatus||refund.status||'',createdAt:refund.createdAt||'',completedAt:refund.completedAt||''})),
    status:item.quoteRefundStatus==='refunded'?'remboursée':item.quotePaymentStatus==='paid'?'payée':(item.status||'nouvelle'),paymentStatus:item.quotePaymentStatus||'not_created',
    paidAt:item.quotePaidAt||'',createdAt:item.createdAt||'',updatedAt:item.updatedAt||item.createdAt||''
  }));
  res.json(rows);
});

function buildEventQuoteSnapshot(db,request) {
  const details=request.quoteDetails || {};
  return {
    kind:'event',revision:request.quoteRevision,merchant:contractMerchant(db),
    customer:{name:request.name,email:request.email,phone:request.phone,company:details.company||''},
    address:eventQuoteAddress(request),issuedAt:request.paymentLinkCreatedAt,expiresAt:request.paymentLinkExpiresAt,
    event:{name:request.eventType,
      experience:details.experience||(request.quoteProject?'Proposition personnalisée':withLocale('fr',()=>eventRequestPathLabel(request.servicePath))),
      experienceEn:details.experienceEn||details.experience||(request.quoteProject?'Tailored proposal':withLocale('en',()=>eventRequestPathLabel(request.servicePath))),
      date:request.preferredDate,time:request.eventTime,duration:details.duration,venue:request.location,
      participants:request.guests,facilitation:details.facilitation,conditions:details.conditions,conditionsEn:details.conditionsEn,
      paymentTerms:details.paymentTerms,paymentTermsEn:details.paymentTermsEn,
      cancellations:details.cancellations,cancellationsEn:details.cancellationsEn,
      responsibilities:details.responsibilities,responsibilitiesEn:details.responsibilitiesEn,
      included:request.quoteProject?details.included:[details.included,...(request.inventoryItems||[]).map(row=>row.name+' × '+row.quantity),
        request.customKit?.sizeLabel].filter(Boolean).join(' · ')},
    items:request.quoteLines?.length?request.quoteLines:[{name:request.quoteDescription||request.eventType,
      en:request.quoteDescription||request.eventType,qty:1,unitPrice:request.quoteSubtotal,lineTotal:request.quoteSubtotal}],
    subtotal:request.quoteSubtotal,discount:request.quoteDiscount||0,shipping:request.quoteShipping,taxes:request.quoteTaxLines,
    total:request.quoteAmount,paymentMethod:'Stripe',
    policies:legal.policySet(db,['sales','privateEvents',...((request.servicePath==='custom'||request.quoteProject?.lines.some(row=>row.kind==='custom'))?['studio']:[])],legacyPublicPolicy('sales'))
  };
}
function eventProposalView(request) {
  if(!request.quoteSnapshot)return {};
  const snapshot=request.quoteAgreement?.snapshot || request.quoteSnapshot;
  return {
    proposal:{fr:agreements.agreementBody(snapshot,'fr',request.reference),en:agreements.agreementBody(snapshot,'en',request.reference)},
    ...(!request.quoteAgreement?{offer:agreements.offer(snapshot)}:{})
  };
}
async function emailAcceptedEventAgreement(request) {
  const record=request.quoteAgreement;
  if(!record||!validEmail(request.email))return;
  const lang=record.language;
  return sendTransactionalEmail({
    to:request.email,replyTo:'events',
    subject:legal.t(lang,'Contrat accepté — ','Accepted agreement — ')+request.reference,
    text:legal.t(lang,'Votre contrat est joint. Le paiement et la confirmation de l’événement font l’objet de communications distinctes.',
      'Your agreement is attached. Payment and event confirmation are handled separately.'),
    attachments:await contractAttachments(record),idempotencyKey:'event-agreement-'+request.id+'-'+request.quoteRevision
  });
}
app.get('/api/event-quotes/:token/proposal.pdf',async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  const request=findEventRequestByPaymentToken(readDB(),req.params.token);
  if(!request||!eventQuoteTokenIsValid(request)||!request.quoteSnapshot)return res.sendStatus(404);
  try{
    const language=I18n.normalize(req.query.lang || request.quoteAgreement?.language || req.locale);
    const bytes=await agreements.agreementPdf(eventAgreementDocument(request),language);
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'})
      .type('application/pdf').attachment('arty-event-proposal.pdf').send(bytes);
  }catch{res.sendStatus(500);}
});
app.post('/api/event-quotes/:token/respond',async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  const db=readDB(),request=findEventRequestByPaymentToken(db,req.params.token);
  if(!request||!eventQuoteTokenIsValid(request)||!request.quoteSnapshot||request.status==='fermée')return res.sendStatus(404);
  const input=req.body||{};
  if(!['sent','viewed','modification_requested'].includes(request.quoteStage) || request.quoteAgreement ||
    request.paymentReference || request.quotePaymentSetup || Number(input.revision)!==request.quoteRevision)return res.sendStatus(409);
  if(input.action==='accept'){
    const offer=agreements.verify(input.token,request.quoteSnapshot);
    if(!offer||!agreements.acceptanceValid(input))return res.sendStatus(409);
    request.quoteAgreement=agreements.accept(input,request.quoteSnapshot,request.reference,{
      revision:request.quoteRevision,frenchDeliveredAt:new Date(offer.issuedAt).toISOString(),channel:'online'
    });
    request.quoteStage='accepted';
    request.locale=input.language;
  }else if(input.action==='decline'||input.action==='request_change'){
    const message=legal.text(input.message,1400);
    if(input.action==='request_change'&&!message)return res.sendStatus(400);
    request.quoteStage=input.action==='decline'?'declined':'modification_requested';
    request.quoteContactResponse={action:input.action,message,at:new Date().toISOString(),revision:request.quoteRevision};
    (request.quoteResponses ||= []).push(request.quoteContactResponse);
  }else{return res.sendStatus(400);}
  request.updatedAt=new Date().toISOString();
  writeDB(db);
  if(input.action==='accept'){
    try{await emailAcceptedEventAgreement(request);}catch(error){console.error('Quote agreement delivery failed:',error.name);}
  }
  res.set('Cache-Control','private, no-store').json({...publicEventQuoteView(request),...eventProposalView(request)});
});
app.post('/api/admin/event-requests/:id/agreement',fullAdminOnly,async(req,res)=>{
  const db=readDB(),request=paymentTarget(db,'event',req.params.id);
  const input=req.body||{},evidence=legal.text(input.evidence,1200);
  if(!request?.quoteSnapshot)return res.sendStatus(404);
  if(!evidence||!agreements.acceptanceValid(input)||request.quoteAgreement||
    !['sent','viewed','modification_requested'].includes(request.quoteStage)||
    Number(input.revision)!==request.quoteRevision||!eventQuoteTokenIsValid(request))return res.sendStatus(409);
  request.quoteAgreement=agreements.accept(input,request.quoteSnapshot,request.reference,{
    revision:request.quoteRevision,channel:'staff-evidence',actor:req.session.email,evidence
  });
  request.quoteStage='accepted';
  request.locale=input.language;
  legal.audit(db,'outside-quote-acceptance',req.session.email,{reference:request.reference,revision:request.quoteRevision});
  writeDB(db);
  try{await emailAcceptedEventAgreement(request);}catch(error){console.error('Quote agreement delivery failed:',error.name);}
  res.json({success:true,request:publicEventQuoteView(request)});
});
app.post('/api/admin/event-requests/:id/agreement-confirmation',fullAdminOnly,async(req,res)=>{
  const db=readDB(),request=paymentTarget(db,'event',req.params.id);
  if(!request?.quoteAgreement || request.quotePaymentStatus!=='paid' || request.paymentResolution?.required ||
    !request.preferredDate||!request.eventTime||!request.location)return res.sendStatus(409);
  if(!request.quoteConfirmedAt){
    if(crmEditConflict(req,request))return res.sendStatus(409);
    request.quoteConfirmedAt=new Date().toISOString();
    request.updatedAt=request.quoteConfirmedAt;
    request.quoteStage='confirmed';
    legal.audit(db,'event-confirmed',req.session.email,{reference:request.reference,revision:request.quoteRevision});
    writeDB(db);
    const lang=request.quoteAgreement.language;
    try{
      if(crmEmailAllowed(req.session)){
        await sendTransactionalEmail({to:request.email,replyTo:'events',idempotencyKey:'event-confirmed-'+request.id+'-'+request.quoteRevision,
          subject:legal.t(lang,'Événement confirmé — ','Event confirmed — ')+request.reference,
          text:[request.eventType,request.preferredDate,request.eventTime,request.location].filter(Boolean).join(' · ')+'\n\n'+policyEmailUrl('private-events',lang),
          attachments:await contractAttachments(request.quoteAgreement,request.quotePaidAt)});
      }
    }catch(error){console.error('Event confirmation delivery failed:',error.name);}
  }
  res.json(publicEventQuoteView(request));
});

app.get('/api/event-quotes/:token', (req, res) => {
  const db = readDB();
  const request = findEventRequestByPaymentToken(db, req.params.token);
  if (!request || !eventQuoteTokenIsValid(request)) return res.status(404).json({ error:I18n.t('Ce lien de paiement est invalide ou expiré') });
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  if(request.quoteStage==='sent'){
    request.quoteStage='viewed';request.quoteViewedAt=new Date().toISOString();writeDB(db);
  }
  res.json({...publicEventQuoteView(request),...eventProposalView(request)});
});

app.post('/api/event-quotes/:token/payment', async (req, res) => {
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  let release;
  try {
    if (!isStripeEnabled()) return res.status(503).json({error:I18n.t('Le paiement Stripe n’est pas disponible')});
    const initial = readDB();
    const request = findEventRequestByPaymentToken(initial,req.params.token);
    if (!request || !eventQuoteTokenIsValid(request) || request.status === 'fermée') return res.status(404).json({error:I18n.t('Ce lien de paiement est invalide ou expiré')});
    if (!crmEventModeMatches(request,stripeEnvironment())) return res.sendStatus(503);
    // Disabling the release flag blocks new live intents but does not stop
    // reconciliation of an already-authorized payment or an existing receipt.
    if(request.crmQuotePaymentEnvironment==='live'&&!request.paymentReference&&!request.quotePaidAt&&
      crmPaymentMode(stripeEnvironment())!=='live')return res.sendStatus(503);
    if (request.quotePaidAt) return res.json({success:true,paid:true,quote:publicEventQuoteView(request)});
    if (request.quoteRevision && !request.quoteAgreement) return res.status(409).json({
      code:'agreement_required',error:I18n.t('Consultez et acceptez le devis en vigueur avant de payer.')
    });
    release=claimEventQuoteOperation(request.id);
    if (!release) return res.status(409).json({error:I18n.t('Une opération de paiement est déjà en cours.')});
    if (money(request.quoteAmount) < 0.5) return res.status(400).json({error:I18n.t('Le montant du devis est invalide')});
    if (!request.paymentReference && !request.quotePaymentSetup) {
      request.quotePaymentSetup = { key:crypto.randomUUID(), createdAt:new Date().toISOString() };
      if(request.quoteAgreement)request.quoteStage='payment_pending';
      writeDB(initial);
    }
    if (!request.paymentReference && !stripeState.canRetryOperation(request.quotePaymentSetup.createdAt)) {
      return res.status(409).json({error:I18n.t('Le statut de ce paiement doit être vérifié par ARTY.')});
    }
    const intent = request.paymentReference ? await retrieveStripePaymentIntent(request.paymentReference) : await createStripePaymentIntentForEventQuote(request);
    const db = readDB();
    const saved = findEventRequestByPaymentToken(db,req.params.token);
    if (!saved || !eventMatchesIntent(saved,intent)) return res.status(409).json({error:I18n.t('Paiement non associé à ce devis')});
    const synced = syncEventRequestFromStripePaymentIntent(db,intent,'payment-link-open');
    writeDB(db);
    if (synced.quotePaidAt) {
      if (!synced.paymentResolution?.required) {
        await syncEventRequestCalendar(synced.id);
        await deliverEventQuotePaidEmail(synced.id);
      }
      return res.json({success:true,paid:true,quote:publicEventQuoteView(synced)});
    }
    if(intent.status==='processing'||intent.status==='requires_capture')return res.json({success:true,processing:true,quote:publicEventQuoteView(synced)});
    if (!eventQuoteTokenIsValid(synced) || synced.status === 'fermée' || intent.status === 'canceled') return res.status(409).json({error:I18n.t('Contactez ARTY pour obtenir un nouveau lien de paiement.')});
    res.json({success:true,publishableKey:process.env.STRIPE_PUBLISHABLE_KEY || '',clientSecret:intent.client_secret || '',paymentIntentId:intent.id,quote:publicEventQuoteView(synced)});
  } catch (error) {
    console.error('Event quote payment error:',error.message);
    res.status(502).json({error:I18n.t('Impossible de préparer le paiement. Réessayez avec ce lien.')});
  } finally {
    release?.();
  }
});
app.post('/api/event-quotes/:token/confirm', async (req, res) => {
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  try {
    let db = readDB();
    let request = findEventRequestByPaymentToken(db, req.params.token);
    if (!request || !eventQuoteTokenIsValid(request)) return res.status(404).json({ error:I18n.t('Ce lien de paiement est invalide ou expiré') });
    const paymentIntentId = String(req.body.paymentIntentId || '').trim();
    if (!paymentIntentId || paymentIntentId !== request.paymentReference) return res.status(400).json({ error:I18n.t('Paiement non associé à ce devis') });
    const paymentIntent = await retrieveStripePaymentIntent(paymentIntentId);
    db=readDB();request=findEventRequestByPaymentToken(db,req.params.token);
    if(!request||request.paymentReference!==paymentIntentId)return res.status(409).json({error:I18n.t('Paiement non associé à ce devis')});
    const synced = syncEventRequestFromStripePaymentIntent(db, paymentIntent, 'client-confirm');
    if (!synced) return res.status(409).json({error:I18n.t('Paiement non associé à ce devis')});
    writeDB(db);
    if (synced.quotePaymentStatus === 'paid' && !synced.paymentResolution?.required) {
      await syncEventRequestCalendar(synced.id);
      await deliverEventQuotePaidEmail(synced.id);
    }
    res.json({ success:true, paid:synced?.quotePaymentStatus === 'paid', quote:publicEventQuoteView(synced || request) });
  } catch (error) {
    console.error('Event quote confirmation error:', error);
    res.status(502).json({error:I18n.t('Impossible de confirmer le paiement. Réessayez avec ce lien.')});
  }
});
const CONTACT_CHANNELS = {
  get contact(){return I18n.t('Renseignements généraux')},
  get support(){return I18n.t('Service à la clientèle')},
  get orders(){return I18n.t('Commandes et livraison')},
  get events(){return I18n.t('Événements et groupes')}
};
function contactChannel(value) {
  const channel = String(value || 'contact').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(CONTACT_CHANNELS, channel) ? channel : 'contact';
}
function sendContactReceiptEmail(contact) {
  return withLocale(contact.locale, () => {

  return sendTransactionalEmail({
    to:contact.email,
    subject:I18n.msg`Votre message à ARTY est bien reçu — ${contact.reference}`,
    idempotencyKey:`contact-receipt-${contact.id}`,
    replyTo:contact.channel,
    html:emailShell({
      title:I18n.t('Merci de nous avoir écrit'),
      intro:I18n.msg`Votre message a été transmis à notre équipe ${CONTACT_CHANNELS[contact.channel].toLowerCase()}.`,
      preheader:I18n.msg`Votre message ${contact.reference} est bien reçu.`,
      content:I18n.html`<p>Bonjour ${escapeEmailHTML(contact.name)},</p><p>Nous vous répondrons dès que possible.</p>${emailTextPanel(contact.message,'neutral')}`,
      footer:I18n.msg`Référence ${contact.reference}. Vous pouvez répondre directement à ce courriel.`
    })
  });

  });
}
function sendContactAdminEmail(contact) {
  return withLocale(contact.locale, () => {

  return sendTransactionalEmail({
    to:businessEmailAddress(contact.channel),
    subject:I18n.msg`Nouveau message — ${CONTACT_CHANNELS[contact.channel]}`,
    idempotencyKey:`contact-admin-${contact.id}`,
    sender:contact.channel,
    replyTo:contact.email,
    html:emailShell({
      title:I18n.t('Nouveau message du site'),
      intro:CONTACT_CHANNELS[contact.channel],
      preheader:I18n.msg`Nouveau message ${contact.reference}.`,
      content:`${emailPanel(I18n.html`<strong style="display:block;margin-bottom:5px;color:#332b22">Client</strong>${escapeEmailHTML(contact.name)}<br>${escapeEmailHTML(contact.email)}`,'orange')}${emailTextPanel(contact.message,'neutral')}`,
      footer:I18n.msg`Référence ${contact.reference}. Répondez à ce courriel pour écrire directement au client.`
    })
  });

  });
}
app.post('/api/contact', optionalAuth, async (req, res, next) => {
  try {
    const normalized = contactCore.normalize(req.body, req.locale);
    if (normalized.error) return res.status(400).json({ error:normalized.error });
    const db = readDB();
    db.contactRequests = Array.isArray(db.contactRequests) ? db.contactRequests : [];
    const previous = normalized.requestKey && db.contactRequests.find(item => item.requestKey === normalized.requestKey);
    const receipt = contact => ({ success:true, message:I18n.t('Votre demande est bien reçue'), reference:contact.reference, emailStatus:contact.emailDelivery?.customer || 'pending' });
    if (previous) {
      if (previous.fingerprint !== normalized.fingerprint) return res.status(409).json({ error:I18n.language() === 'en' ? 'This submission has changed. Please send a new request.' : 'Cet envoi a été modifié. Veuillez créer une nouvelle demande.' });
      return res.json(receipt(previous));
    }
    const { contact, ticket } = contactCore.create(normalized, db, req.session, req.locale, privacyConsent.attribution(req,marketingCore,req.body?.marketingAttribution));
    db.contactRequests.push(contact);
    db.supportRequests = Array.isArray(db.supportRequests) ? db.supportRequests : [];
    departmentMail.ensureReference(ticket);
    db.supportRequests.push(ticket);
    // Persist before awaiting email. A retry sees the saved key even while delivery is in flight.
    writeDB(db);
    const deliver = fn => Promise.resolve().then(fn).catch(() => ({ status:'failed' }));
    const [customerEmail, adminEmail] = await Promise.all([
      deliver(() => sendSupportRequestReceiptEmail(ticket)),
      deliver(() => sendSupportRequestAdminEmail(ticket))
    ]);
    const latest = readDB();
    const delivery = { customer:customerEmail.status, admin:adminEmail.status, recipient:businessEmailAddress(ticket.channel), sentAt:new Date().toISOString() };
    const saved = (latest.contactRequests || []).find(item => item.id === contact.id);
    const savedTicket = (latest.supportRequests || []).find(item => item.id === ticket.id);
    if (saved) saved.emailDelivery = delivery;
    if (savedTicket) savedTicket.emailDelivery = delivery;
    writeDB(latest);
    // Email is a notification, not the source of truth: the support inbox already has the request.
    return res.json(receipt(saved || contact));
  } catch (error) { next(error); }
});


function normalizeTags(raw) {
  if (Array.isArray(raw)) return raw.map(t => String(t).trim()).filter(Boolean);
  return String(raw || '').split(',').map(t => t.trim()).filter(Boolean);
}
function normalizeKitPayload(body, existing = {}) {
  const payload = { ...body, translations:normalizeTranslations(body.translations,existing.translations) };
  delete payload.tags;
  delete payload.badges;
  payload.price = parseFloat(body.price) || 0;
  payload.categoryId = body.categoryId ? parseInt(body.categoryId) : (existing.categoryId || null);
  payload.inStock = body.inStock === undefined ? (existing.inStock !== false) : (body.inStock === true || body.inStock === 'true');
  payload.featured = body.featured === undefined ? !!existing.featured : (body.featured === true || body.featured === 'true');
  payload.shortDesc = body.shortDesc || '';
  payload.description = body.description || '';
  payload.image = body.image || '';
  delete payload.difficulty;
  return payload;
}

function normalizeEventPayload(body, existing = {}) {
  const payload = { ...body, translations:normalizeTranslations(body.translations,existing.translations) };
  payload.title = body.title || existing.title || '';
  payload.description = body.description || '';
  payload.date = body.date || existing.date || '';
  payload.time = body.time || existing.time || '18:00';
  payload.duration = body.duration || existing.duration || I18n.t('2 heures');
  payload.price = parseFloat(body.price) || 0;
  payload.ticketOptions = body.ticketOptions === undefined ? ticketPricing.normalizeOptions(existing.ticketOptions || []) : ticketPricing.normalizeOptions(body.ticketOptions);
  payload.maxSpots = parseInt(body.maxSpots) || existing.maxSpots || 20;
  payload.showMaxCapacity = body.showMaxCapacity === undefined
    ? !!existing.showMaxCapacity
    : (body.showMaxCapacity === true || body.showMaxCapacity === 'true');
  payload.bookedSpots = parseInt(existing.bookedSpots) || 0;
  payload.location = body.location || '';
  payload.image = body.image || '';
  payload.eventType = body.eventType || existing.eventType || 'atelier';
  payload.status = body.status || existing.status || 'published';
  payload.featured = body.featured === true || body.featured === 'true';
  payload.includes = normalizeTags(body.includes ?? existing.includes);
  payload.hostNote = body.hostNote || '';
  return payload;
}

// ========== ADMIN ==========
function initializeAdminAlertBaseline(db){
  if(!db.adminNotificationsBaselineAt){
    // Enable notifications from the rollout of this feature, not from the
    // first admin visit. This avoids silently losing messages that arrive
    // between deployment and the owner's first login. Older history stays read.
    db.adminNotificationsBaselineAt='2026-11-13T02:29:00.000Z';
    writeDB(db);
  }
}
app.get('/api/admin/notifications',adminOnly,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  if(process.env.ARTY_CRM_ENABLED==='1'){
    try{return res.json(adminAlerts.crmSnapshot(await app.locals.crmNotificationFeed(req),req.session));}
    catch(error){return res.sendStatus(error.status===403?403:503);}
  }
  const db=readDB();initializeAdminAlertBaseline(db);
  res.json(adminAlerts.getAlertSnapshot(db,req.session));
});
app.post('/api/admin/notifications/seen',adminOnly,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  if(process.env.ARTY_CRM_ENABLED==='1'){
    // Compatibility for legacy section links: mark only real, visible CRM
    // alerts up to the submitted snapshot, never a blanket timestamp.
    const kind=String(req.body?.kind||''),stamp=Date.parse(req.body?.through);
    if(!adminAlerts.CATEGORIES.includes(kind)||!Number.isFinite(stamp))return res.status(400).json({error:'Invalid notification category or timestamp'});
    try{
      const feed=await app.locals.crmNotificationFeed(req);
      const snapshot=adminAlerts.crmSnapshot(feed,req.session);
      if(!snapshot.allowed[kind])return res.sendStatus(400);
      const keys=feed.items.filter(row=>adminAlerts.crmCategory(row)===kind&&Date.parse(row.at)<=stamp&&!feed.read.includes(row.key)).map(row=>row.key);
      const db=readDB();
      require('./crm-desk-alerts').rememberReads(db,req.session,keys);
      if(keys.length)writeDB(db);
      feed.read=db.crmAlertReads[String(req.session.userId)]||[];
      return res.json({success:true,seen:new Date(stamp).toISOString(),notification:adminAlerts.crmSnapshot(feed,req.session)});
    }catch(error){return res.sendStatus(error.status===403?403:503);}
  }
  const db=readDB();initializeAdminAlertBaseline(db);
  const seen=adminAlerts.markCategorySeen(db,req.session,String(req.body?.kind||''),req.body?.through);
  if(!seen)return res.status(400).json({error:'Invalid notification category or timestamp'});
  writeDB(db);
  res.json({success:true,seen,notification:adminAlerts.getAlertSnapshot(db,req.session)});
});
app.get('/api/admin/stats', adminOnly, (req, res) => { const db=readDB(); const a=computeAdminAnalytics(db); res.json({totalKits:db.kits.length,totalEvents:db.events.length,totalUsers:db.users.length,totalOrders:a.ordersCount,totalTestOrders:a.testOrdersCount,totalCategories:(db.categories||[]).length,totalDiscounts:(db.discounts||[]).length,totalRefunds:(db.refunds||[]).length,revenue:a.revenue,totalSales:a.revenue,lowInventoryCount:a.lowInventory.length}); });
app.get('/api/admin/storage', adminOnly, (req, res) => { res.json({ ...getStorageHealth(), collectionCounts: getCollectionCountsSafe() }); });
app.get('/api/admin/kits', adminOnly, (req, res) => {
  const db=readDB(),canInventory=req.session?.role==='admin'||(req.session?.permissions||[]).includes('inventory');
  const rows=(db.kits||[]).map(k=>{
    const kit = req.session?.role === 'admin' ? k : suppressLegacyPlayback(k, db);
    const enriched=enrichPublicKit(productOptions.resolveKit(db,kit),db);
    enriched.manualInStock=k.inStock!==false;
    if(canInventory)return enriched;
    const {stockQty,lowStockThreshold,trackInventory,isLowStock,...withoutInventory}=enriched;
    return withoutInventory;
  });
  res.json(rows);
});

app.get('/api/admin/home-favorite-kits',adminOnly,(req,res)=>{
  const db=readDB();res.set('Cache-Control','no-store');
  res.json((db.kits||[]).map(kit=>({id:kit.id,name:kit.name,translations:kit.translations,image:kit.image,images:kit.images,homeFavorite:kit.homeFavorite===true,visible:kit.visible!==false,inStock:isKitAvailable(kit)})));
});
app.put('/api/admin/home-favorite-kits', adminOnly, (req, res) => {
  const db = readDB();
  if(!Array.isArray(req.body?.kitIds)||req.body.kitIds.some(id=>!Number.isSafeInteger(Number(id))||Number(id)<1))return res.status(400).json({error:I18n.t('Sélection invalide')});
  const kitIds = [...new Set(req.body.kitIds.map(Number))];
  if (kitIds.length > 5) return res.status(400).json({ error:I18n.t('Vous pouvez sélectionner un maximum de 5 kits favoris pour la page d’accueil.') });
  const existingIds = new Set((db.kits || []).map(kit => Number(kit.id)));
  const invalid = kitIds.find(id => !existingIds.has(Number(id)));
  if (invalid !== undefined) return res.status(400).json({ error:I18n.t('Un des produits sélectionnés est introuvable.') });
  const selected = new Set(kitIds.map(Number));
  for (const kit of (db.kits || [])) kit.homeFavorite = selected.has(Number(kit.id));
  writeDB(db);
  res.json({ success:true, kitIds, count:kitIds.length });
});

app.get('/api/admin/orders', adminOnly, (req, res) => {
  const db = readDB();
  res.json((db.orders || []).sort((a,b) => new Date(b.createdAt) - new Date(a.createdAt)).map(order=>({...order,cancellationInfo:orderCancellation.cancellationDetails(order)})));
});
app.patch(['/api/admin/orders/:id/test','/api/crm/business/orders/:id/test'], staffAccessOwner, (req, res) => {
  const db = readDB();
  const order = (db.orders || []).find(item => String(item.id) === String(req.params.id));
  if (!order) return res.status(404).json({ error:I18n.t('Commande non trouvée') });
  if(crmEditConflict(req,order))return res.sendStatus(409);
  const isTest = req.body.isTest === true || req.body.isTest === 'true';
  order.isTest = isTest;
  order.testMarkedAt = isTest ? new Date().toISOString() : '';
  order.testMarkedBy = isTest ? (req.session.email || 'admin') : '';
  order.updatedAt = new Date().toISOString();
  for (const booking of (db.bookings || []).filter(item => String(item.sourceOrderId || '') === String(order.id))) booking.isTest = isTest;
  writeDB(db);
  res.json(req.session.audience==='crm'?{success:true,isTest:order.isTest,updatedAt:order.updatedAt}:{ success:true, order, analytics:computeAdminAnalytics(db) });
});
app.post('/api/admin/orders/mark-all-test', fullAdminOnly, (req, res) => {
  const db = readDB();
  const now = new Date().toISOString();
  let count = 0;
  for (const order of (db.orders || [])) {
    if (order.isTest) continue;
    order.isTest = true;
    order.testMarkedAt = now;
    order.testMarkedBy = req.session.email || 'admin';
    order.updatedAt = now;
    count += 1;
  }
  for (const booking of (db.bookings || [])) {
    if ((db.orders || []).some(order => String(order.id) === String(booking.sourceOrderId || '') && order.isTest)) booking.isTest = true;
  }
  writeDB(db);
  res.json({ success:true, count, analytics:computeAdminAnalytics(db) });
});
app.get('/api/admin/support-requests', adminOnly, (req, res) => {
  const db = readDB();
  res.json((db.supportRequests || []).filter(ticket=>departmentMail.canSee(req.session,ticket)).sort((a,b) => new Date(b.updatedAt||b.createdAt) - new Date(a.updatedAt||a.createdAt)).map(request=>supportAdminView(db,request)));
});
app.get('/api/admin/support/team',adminOnly,(req,res)=>{
  const db=readDB(),selected=String(req.query.department||'');
  if(selected&&!departmentMail.departments.includes(selected))return res.sendStatus(400);
  const departments=selected?[selected]:departmentMail.departments;
  const team=new Map();
  for(const dep of departments)if(departmentMail.canSee(req.session,{department:dep}))
    for(const person of departmentMail.assignees(db,dep))team.set(person.email,person);
  res.json([...team.values()].sort((a,b)=>a.name.localeCompare(b.name)));
});
async function deliverDepartmentReply(request,messageId,session){
  let result;
  try{result=crmEmailAllowed(session)?await sendSupportReplyEmail(request,messageId):{status:'disabled'};}
  catch{result={status:'failed',deliveryUncertain:true};}
  mutateDB(db=>{
    const ticket=(db.supportRequests||[]).find(row=>row.id===request.id);
    const message=ticket?.messages?.find(row=>row.id===messageId);
    if(!message)return false;
    message.delivery=result.deliveryUncertain?'attention':result.status;
    message.deliveryAt=new Date().toISOString();
    if(result.id)message.resendId=String(result.id).slice(0,200);
    return true;
  });
  return result;
}
app.patch('/api/admin/support-requests/:id', adminOnly, async (req, res) => {
  const db = readDB();
  const request = (db.supportRequests || []).find(item => String(item.id) === String(req.params.id));
  if (!request||!departmentMail.canSee(req.session,request)) return res.status(404).json({ error: I18n.t('Demande non trouvée') });
  if (crmEditConflict(req,request)||!departmentMail.canWork(req.session,request))return res.sendStatus(409);
  const now=new Date().toISOString(),previousStatus=String(request.status||'nouvelle'),previousReply=String(request.adminReply||''),previousAssignedTo=String(request.assignedTo||'');
  const status = String(req.body.status ?? request.status ?? 'nouvelle').trim().toLowerCase();
  const priority=String(req.body.priority ?? request.priority ?? 'normal').trim().toLowerCase();
  let assignedTo=String(req.body.assignedTo ?? request.assignedTo ?? '').trim().toLowerCase().slice(0,240);
  const oldDepartment=departmentMail.department(request);
  const nextDepartment=req.body.department===undefined?oldDepartment:String(req.body.department);
  if(!departmentMail.departments.includes(nextDepartment))return res.sendStatus(400);
  if(nextDepartment!==oldDepartment&&req.session.role!=='admin')return res.sendStatus(403);
  if(nextDepartment!==oldDepartment&&req.body.assignedTo===undefined)assignedTo='';
  if(req.session.role!=='admin'&&assignedTo&&assignedTo!==req.session.email)return res.sendStatus(403);
  const adminReply = String(req.body.adminReply ?? request.adminReply ?? '').trim().slice(0, 2400);
  if (!SUPPORT_STATUSES.includes(status)) return res.status(400).json({ error: I18n.t('Statut invalide') });
  if (!SUPPORT_PRIORITIES.includes(priority)) return res.status(400).json({ error: I18n.t('Priorité invalide') });
  const hasReply=adminReply&&adminReply!==previousReply;
  if(hasReply&&(nextDepartment!==oldDepartment||nextDepartment==='review'))return res.status(400).json({error:'Assign the correct department before replying.'});
  if(hasReply&&!assignedTo)assignedTo=req.session.email;
  if(assignedTo&&!departmentMail.assignees(db,nextDepartment).some(row=>row.email===assignedTo))
    return res.status(400).json({error:I18n.t('Responsable support invalide')});
  request.messages=Array.isArray(request.messages)?request.messages:supportMessages({...request,adminReply:previousReply});
  request.status=status;request.priority=priority;request.department=nextDepartment;request.assignedTo=assignedTo;request.adminReply=adminReply;request.updatedAt=now;
  departmentMail.ensureReference(request);
  request.history=Array.isArray(request.history)?request.history:[];
  if(previousStatus!==status)request.history.push({type:'status',from:previousStatus,to:status,at:now,by:req.session.email||'admin'});
  if(oldDepartment!==nextDepartment)request.history.push({type:'department',from:oldDepartment,to:nextDepartment,at:now,by:req.session.email||'admin'});
  if(previousAssignedTo!==assignedTo)request.history.push({type:'assignment',from:previousAssignedTo,to:assignedTo,at:now,by:req.session.email||'admin'});
  if(status==='fermée')request.closedAt=request.closedAt||now;else request.closedAt='';
  let replyId;
  if(hasReply){
    request.repliedAt=now;request.firstResponseAt=request.firstResponseAt||now;
    replyId='MSG-'+crypto.randomUUID();
    request.messages.push({id:replyId,role:'staff',body:adminReply,at:now,by:req.session.email||'ARTY',delivery:'pending'});
    request.history.push({type:'staff_reply',from:previousStatus,to:status,at:now,by:req.session.email||'admin'});
  }
  writeDB(db);
  const emailResult=replyId?await deliverDepartmentReply(request,replyId,req.session):{status:'not_needed'};
  const latestDb=readDB(),latest=(latestDb.supportRequests||[]).find(row=>row.id===request.id)||request;
  res.json({ success:true, request:req.session.audience==='crm'?customerSupportView(latest):supportAdminView(latestDb,latest), emailStatus:emailResult.status });
});
app.post('/api/admin/support-requests/:id/reply',adminOnly,async(req,res)=>{
  const db=readDB(),request=(db.supportRequests||[]).find(item=>String(item.id)===String(req.params.id));
  if(!request||!departmentMail.canSee(req.session,request))return res.status(404).json({error:I18n.t('Demande non trouvée')});
  if(!departmentMail.canWork(req.session,request)||crmEditConflict(req,request))return res.sendStatus(409);
  if(departmentMail.department(request)==='review')return res.status(400).json({error:'Assign the correct department before replying.'});
  departmentMail.ensureReference(request);
  if(!request.assignedTo)request.assignedTo=req.session.email;
  const message=String(req.body.message||'').trim().slice(0,2400);if(message.length<2)return res.status(400).json({error:I18n.t('Ajoutez une réponse')});
  const now=new Date().toISOString(),previous=request.status||'nouvelle',previousReply=String(request.adminReply||'');
  request.messages=Array.isArray(request.messages)?request.messages:supportMessages({...request,adminReply:previousReply});
  request.adminReply=message;
  const replyId='MSG-'+crypto.randomUUID();
  request.messages.push({id:replyId,role:'staff',body:message,at:now,by:req.session.email||'ARTY',delivery:'pending'});
  request.status=SUPPORT_STATUSES.includes(String(req.body.status||''))?String(req.body.status):'répondue';
  request.repliedAt=now;request.firstResponseAt=request.firstResponseAt||now;request.updatedAt=now;
  request.history=Array.isArray(request.history)?request.history:[];request.history.push({type:'staff_reply',from:previous,to:request.status,at:now,by:req.session.email||'admin'});
  writeDB(db);const emailResult=await deliverDepartmentReply(request,replyId,req.session);
  const latestDb=readDB(),latest=(latestDb.supportRequests||[]).find(row=>row.id===request.id)||request;
  res.json({success:true,request:req.session.audience==='crm'?customerSupportView(latest):supportAdminView(latestDb,latest),emailStatus:emailResult.status});
});
app.post('/api/admin/support-requests/:id/note',adminOnly,(req,res)=>{
  const db=readDB(),request=(db.supportRequests||[]).find(item=>String(item.id)===String(req.params.id));
  if(!request||!departmentMail.canSee(req.session,request))return res.status(404).json({error:I18n.t('Demande non trouvée')});
  if(!departmentMail.canWork(req.session,request)||crmEditConflict(req,request))return res.sendStatus(409);
  const body=String(req.body.note||'').trim().slice(0,2400);if(body.length<2)return res.status(400).json({error:I18n.t('Ajoutez une note')});
  const note={id:`NOTE-${Date.now().toString(36).toUpperCase()}`,body,at:new Date().toISOString(),by:req.session.email||'admin'};
  request.internalNotes=Array.isArray(request.internalNotes)?request.internalNotes:[];request.internalNotes.push(note);request.updatedAt=note.at;
  request.history=Array.isArray(request.history)?request.history:[];request.history.push({type:'internal_note',from:'',to:'',at:note.at,by:note.by});
  writeDB(db);res.json({success:true,request:req.session.audience==='crm'?{id:request.id,updatedAt:request.updatedAt}:supportAdminView(db,request)});
});
app.post('/api/admin/orders/:id/contact',adminOnly,async(req,res)=>{
  const db=readDB(),order=(db.orders||[]).find(row=>String(row.id)===String(req.params.id));
  if(!order)return res.sendStatus(404);
  if(!departmentMail.routingEnabled())return res.status(503).json({error:'Department email routing is not enabled.'});
  const outcome=crmCommerce.makeOrderContact(db,order,req.session,{body:req.body.message,requestKey:req.body.requestKey,expectedUpdatedAt:req.body.expectedUpdatedAt});
  if(outcome.error)return res.sendStatus(outcome.error);
  if(outcome.replay)return res.json({success:true,ticketId:outcome.ticket.id,emailStatus:outcome.message.delivery||'pending',replayed:true});
  writeDB(db);
  const delivery=await deliverDepartmentReply(outcome.ticket,outcome.message.id,req.session);
  res.json({success:true,ticketId:outcome.ticket.id,emailStatus:delivery.status});
});
app.put('/api/admin/orders/:id/status', adminOnly, async (req, res) => {
  const db = readDB();
  const id = String(req.params.id || '');
  const i = (db.orders || []).findIndex(o => String(o.id) === id);
  if (i === -1) return res.status(404).json({ error: I18n.t('Commande non trouvée') });
  const allowed = ['en attente de paiement', 'payée', 'préparation', 'expédiée', 'livrée', 'annulée', 'remboursée'];
  const status = String(req.body.status || '').trim();
  if (!allowed.includes(status)) return res.status(400).json({ error: I18n.t('Statut invalide') });

  const order = db.orders[i];
  if (crmEditConflict(req,order))return res.sendStatus(409);
  if (status === 'remboursée' && order.refundStatus !== 'refunded') return res.status(409).json({error:I18n.t('Utilisez le remboursement Stripe pour confirmer le remboursement.')});
  const fulfillment = ['payée','préparation','expédiée','livrée'].includes(status);
  const oldStatus = order.status;
  const hadReleasedSeats = order.eventSeatsReleased;
  const reopening = oldStatus === 'annulée' || order.inventoryRestocked || hadReleasedSeats || order.paymentResolution?.required;
  const hasRefund = oldStatus === 'remboursée' || ['refunded','refund_pending'].includes(order.refundStatus) ||
    ['refunded','refund_pending'].includes(order.paymentStatus) ||
    (reopening && (order.refundStatus === 'partial_refund' || Number(order.refundedTotal) > 0)) ||
    targetRefunds(db,'order',order).some(row => refundStatus(row) === 'creating' || refundPending(row) || (reopening && refundStatus(row) === 'succeeded'));
  if (fulfillment && (hasRefund || (!stripeState.confirmedPayment(order) && (order.paymentProvider === 'stripe' || status !== 'payée')))) {
    return res.status(409).json({error:I18n.t('Vérifiez le paiement et les remboursements avant de traiter la commande.')});
  }
  const trackingInput = req.body.tracking && typeof req.body.tracking === 'object' ? req.body.tracking : {};
  const currentTracking = order.tracking && typeof order.tracking === 'object' ? order.tracking : {};
  const previousTracking = JSON.stringify([currentTracking.carrier || '', currentTracking.number || '', currentTracking.url || '', currentTracking.estimatedDelivery || '']);
  const trackingUrl = String(trackingInput.url ?? currentTracking.url ?? '').trim().slice(0, 500);
  if (trackingUrl && !/^https?:\/\//i.test(trackingUrl)) return res.status(400).json({ error: I18n.t('Le lien de suivi doit commencer par http:// ou https://') });
  if (fulfillment) {
    const reservations = recoverOrderReservations(db,order);
    if (reservations.error) {
      order.paymentResolution = { required:true, reason:'reservation_unavailable', at:new Date().toISOString() };
      writeDB(db);
      return res.status(409).json({error:reservations.error});
    }
  }
  order.status = status;
  order.tracking = {
    carrier: String(trackingInput.carrier ?? currentTracking.carrier ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
    number: String(trackingInput.number ?? currentTracking.number ?? '').replace(/\s+/g, ' ').trim().slice(0, 100),
    url: trackingUrl,
    estimatedDelivery: String(trackingInput.estimatedDelivery ?? currentTracking.estimatedDelivery ?? '').trim().slice(0, 20),
    updatedAt: new Date().toISOString()
  };
  const trackingChanged = previousTracking !== JSON.stringify([order.tracking.carrier, order.tracking.number, order.tracking.url, order.tracking.estimatedDelivery]);
  if (fulfillment) {
    order.paymentStatus = 'paid';
    if (order.paymentResolution?.required) order.paymentResolution = {...order.paymentResolution,required:false,resolvedAt:new Date().toISOString(),resolvedBy:req.session.email};
    order.paidAt = order.paidAt || new Date().toISOString();
    ensurePaidOrderBookings(db,order,{restoreCancelled: oldStatus === 'annulée' || hadReleasedSeats});
  }
  if (status === 'annulée') {
    if (oldStatus !== 'annulée') orderCancellation.recordCancellation(order,'admin_cancelled',{
      by:req.session.email||'admin',note:req.body.cancelNote
    });
    else if (Object.prototype.hasOwnProperty.call(req.body||{},'cancelNote') && order.cancellation?.reason==='admin_cancelled')
      order.cancellation.note=String(req.body.cancelNote||'').trim().slice(0,500);
    const unsettled = order.paymentProvider === 'stripe' && !stripeState.confirmedPayment(order) &&
      order.stripe?.status !== 'canceled' && (order.paymentReference || order.paymentSetup);
    if (!unsettled) {
      if (!['refund_pending','refunded'].includes(order.paymentStatus)) order.paymentStatus = stripeState.confirmedPayment(order) ? 'refund_needed' : 'cancelled';
      if (!order.shippedAt && !order.deliveredAt) releaseOrderInventory(db,order,I18n.t('Commande annulée'));
      releaseEventSeatsForOrder(db, order);
      cancelOrderTicketBookings(db, order);
    }
  }
  if (oldStatus === 'annulée' && ['en attente de paiement','payée','préparation','expédiée','livrée'].includes(status)) orderCancellation.clearCancellation(order);
  order.statusHistory = order.statusHistory || [];
  if (oldStatus !== status) order.statusHistory.push({ from: oldStatus || '', to: status, at: new Date().toISOString(), by: req.session.email || 'admin', ...(status==='annulée'?{cancellationReason:order.cancellation?.reason||'admin_cancelled'}:{}) });
  if (status === 'expédiée' && !order.shippedAt) order.shippedAt = new Date().toISOString();
  if (status === 'livrée' && !order.deliveredAt) order.deliveredAt = new Date().toISOString();
  order.updatedAt = new Date().toISOString();
  writeDB(db);
  const delivery = crmEmailAllowed(req.session) && fulfillment && (status === 'payée' || oldStatus === 'annulée') ? await deliverPaidOrderCommunications(order.id, 'admin-payment') : { status:'not_sent', tickets:[] };
  const statusDelivery = crmEmailAllowed(req.session) && status !== 'payée' && (oldStatus !== status || (status === 'expédiée' && trackingChanged)) ? await deliverOrderStatusEmail(order.id, status, 'admin-status') : { status:'not_needed' };
  const latestOrder = (readDB().orders || []).find(item => String(item.id) === String(order.id)) || order;
  res.json({ success: true, order:latestOrder, emailStatus:delivery.status, statusEmailStatus:statusDelivery.status, tickets:delivery.tickets });
});




app.get('/api/admin/workspace-mode',auth,(req,res)=>{
  if(!['admin','staff'].includes(req.session.role))return res.sendStatus(403);
  res.set('Cache-Control','no-store').json({legacyOperations:crmStandalone.legacyOperations(req)});
});
app.get('/api/admin/website-overview', adminOnly, (req,res)=>{
  res.set('Cache-Control','no-store');
  const db=readDB();
  res.json(require('./admin-website-overview').buildOverview(db,kit=>enrichPublicKit(kit,db),isDiscountActive));
});

app.get('/api/admin/analytics', adminOnly, (req, res) => {
  res.json(computeAdminAnalytics(readDB()));
});

app.get('/api/admin/inventory/workspace',adminOnly,(req,res)=>{
  const db=readDB();res.set('Cache-Control','no-store');
  res.json(require('./admin-inventory-workspace').projectInventory(db,kit=>enrichPublicKit(kit,db)));
});
app.get('/api/admin/inventory/history',adminOnly,(req,res)=>{
  const id=String(req.query.kitId||'');
  if(!/^\d{1,16}$/.test(id))return res.sendStatus(400);
  const db=readDB();
  if(!(db.kits||[]).some(kit=>String(kit.id)===id))return res.sendStatus(404);
  res.set('Cache-Control','no-store');
  res.json(require('./admin-inventory-workspace').projectHistory(db,id));
});
app.get('/api/admin/inventory', adminOnly, (req, res) => {
  const db = readDB();
  res.json((db.kits || []).map(k => enrichPublicKit(k, db)).sort((a,b) => Number(a.stockQty ?? 999999) - Number(b.stockQty ?? 999999)));
});

app.post('/api/admin/kits/:id/inventory', adminOnly, (req, res) => {
  const db = readDB();
  const kitId = parseInt(req.params.id);
  const kit = (db.kits || []).find(k => k.id === kitId);
  if (!kit) return res.status(404).json({ error: I18n.t('Kit non trouvé') });
  const mode = String(req.body.mode || 'adjust');
  if(req.body.expectedStock!==undefined){
    const check=require('./admin-inventory-workspace').validateAdjustment(kit,getStockQty(kit),req.body);
    if(check.status)return res.status(check.status).json({error:check.error});
  }
  const qty = parseInt(req.body.quantity);
  if (!Number.isFinite(qty)) return res.status(400).json({ error: I18n.t('Quantité invalide') });
  const before = Number.isFinite(Number(kit.stockQty)) ? Number(kit.stockQty) : 0;
  const after = mode === 'set' ? Math.max(0, qty) : Math.max(0, before + qty);
  kit.stockQty = after;
  kit.inStock = after > 0;
  kit.updatedAt = new Date().toISOString();
  db.inventoryMovements = db.inventoryMovements || [];
  db.inventoryMovements.push({ id: Date.now(), kitId, kitName: kit.name, type: mode, quantity: after - before, before, after, reason: String(req.body.reason || I18n.t('Ajustement admin')).slice(0,300), createdAt: new Date().toISOString(), by: req.session.email || 'admin' });
  writeDB(db);
  res.json({ success: true, kit: enrichPublicKit(kit, db) });
});

app.get('/api/admin/discounts', adminOnly, (req, res) => {
  const db = readDB();
  res.json((db.discounts || []).sort((a,b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)));
});
app.post('/api/admin/discounts', adminOnly, (req, res) => {
  const db = readDB();
  const discount = normalizeDiscountPayload(req.body);
  const discountError = validateDiscountDefinition(discount, db);
  if (discountError) return res.status(400).json({ error: discountError });
  discount.id = (db.discounts || []).length ? Math.max(...db.discounts.map(d => Number(d.id) || 0)) + 1 : 1;
  discount.createdAt = new Date().toISOString();
  discount.updatedAt = new Date().toISOString();
  db.discounts = db.discounts || [];
  db.discounts.push(discount);
  writeDB(db);
  res.json({ success: true, discount });
});
app.put('/api/admin/discounts/:id', adminOnly, (req, res) => {
  const db = readDB();
  const i = (db.discounts || []).findIndex(d => d.id === parseInt(req.params.id));
  if (i === -1) return res.status(404).json({ error: I18n.t('Rabais non trouvé') });
  const updatedDiscount = { ...db.discounts[i], ...normalizeDiscountPayload(req.body, db.discounts[i]), id: db.discounts[i].id, createdAt: db.discounts[i].createdAt, updatedAt: new Date().toISOString() };
  const discountError = validateDiscountDefinition(updatedDiscount, db, db.discounts[i].id);
  if (discountError) return res.status(400).json({ error: discountError });
  db.discounts[i] = updatedDiscount;
  writeDB(db);
  res.json({ success: true, discount: db.discounts[i] });
});
app.delete('/api/admin/discounts/:id', adminOnly, (req, res) => {
  const db = readDB();
  db.discounts = (db.discounts || []).filter(d => d.id !== parseInt(req.params.id));
  writeDB(db);
  res.json({ success: true });
});


app.get('/api/admin/refunds', adminOnly, async (req, res) => {
  if(!hasRefundPermission(req.session,'order'))return res.sendStatus(403);
  try {
    const pending = (readDB().refunds || []).filter(item => item.stripeRefundId && refundPending(item));
    for (const refund of pending) {
      try {
        const remote = await retrieveStripeRefund(refund.stripeRefundId);
        mutateDB(db => applyStripeRefund(db, remote) || false);
      } catch (error) { console.warn('Stripe refund reconciliation failed:', error.message); }
    }
    const session = getSession(req);
    if (!hasRefundPermission(session, 'order')) return res.sendStatus(session ? 403 : 401);
    res.json((readDB().refunds || []).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)));
  } catch (error) { res.status(500).json({error:I18n.t('Impossible de charger les remboursements')}); }
});
app.post('/api/admin/orders/:id/refund', adminOnly, (req,res) => refundPayment('order',req,res));

// Categories CRUD
app.post('/api/admin/categories', adminOnly, (req, res) => {
  const db=readDB(); const {name,slug,image,parent}=req.body;
  if(!name) return res.status(400).json({error:I18n.t('Nom requis')});
  const cat = { translations:normalizeTranslations(req.body.translations), id: (db.categories||[]).length>0 ? Math.max(...db.categories.map(c=>c.id))+1 : 1, name, slug:slug||name.toLowerCase().replace(/\s+/g,'-'), image:image||'', parent:parent||'none', order:(db.categories||[]).length+1 };
  if(!db.categories) db.categories=[]; db.categories.push(cat); writeDB(db);
  res.json({success:true,category:cat});
});
app.put('/api/admin/categories/:id', adminOnly, (req, res) => {
  const db=readDB(); const idx=(db.categories||[]).findIndex(c=>c.id===parseInt(req.params.id)); if(idx===-1) return res.status(404).json({error:I18n.t('Non trouvé')});
  db.categories[idx]={...db.categories[idx],...req.body,id:db.categories[idx].id}; writeDB(db);
  res.json({success:true,category:db.categories[idx]});
});
app.delete('/api/admin/categories/:id', adminOnly, (req, res) => { const db=readDB(); db.categories=(db.categories||[]).filter(c=>c.id!==parseInt(req.params.id)); writeDB(db); res.json({success:true}); });

app.put('/api/admin/announcement', adminOnly, (req, res) => {
  const db = readDB();
  const message = String(req.body.message || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  const enabled = (req.body.enabled === true || req.body.enabled === 'true') && Boolean(message);
  db.announcement = { enabled, message, translations:normalizeTranslations(req.body.translations,db.announcement?.translations) };
  writeDB(db);
  res.json({ success: true, announcement: db.announcement });
});

const PRODUCT_IMAGE_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif'
};
function isValidUploadedImage(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  if (mime === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  if (mime === 'image/webp') return buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  if (mime === 'image/avif') return buffer.toString('ascii', 4, 12).includes('ftyp');
  return false;
}
async function uploadProductImage(req, res) {
  try {
    const dataUrl = String(req.body.dataUrl || '');
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp|avif));base64,([a-z0-9+/=\r\n]+)$/i);
    if (!match || !PRODUCT_IMAGE_TYPES[match[1].toLowerCase()]) return res.status(400).json({ error: I18n.t('Format accepté: JPG, PNG, WEBP ou AVIF') });
    const mime = match[1].toLowerCase();
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length || buffer.length > 10 * 1024 * 1024) return res.status(400).json({ error: I18n.t('L’image doit faire moins de 10 Mo') });
    if (!isValidUploadedImage(buffer, mime)) return res.status(400).json({ error: I18n.t('Le fichier image est invalide') });

    // Normalize every new catalog image to a web-friendly WebP. This caps the
    // dimensions and strips camera metadata before the file reaches public storage.
    const optimized = await optimizeImageBuffer(buffer);
    fs.mkdirSync(PRODUCT_UPLOADS_DIR, { recursive: true });
    const originalName = String(req.body?.fileName || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    const stem = marketingCore.slugify(originalName, 'product');
    const filename = `${stem}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.webp`;
    fs.writeFileSync(path.join(PRODUCT_UPLOADS_DIR, filename), optimized, { flag: 'wx' });
    res.json({
      success: true,
      url: `/uploads/${filename}`,
      originalBytes: buffer.length,
      storedBytes: optimized.length
    });
  } catch (err) {
    console.error('Product image upload failed:', err.message);
    res.status(500).json({ error: I18n.t('Impossible de téléverser l’image') });
  }
}
app.post('/api/admin/product-images', adminOnly, uploadProductImage);
app.post('/api/privacy/preferences',privacyConsent.savePreferences);
app.post('/api/admin/marketing/meta-test', fullAdminOnly, (req,res)=>{
  if (!req.get('authorization') || !req.is('application/json')) return res.sendStatus(403);
  const until=metaConversions.startTest(req.session,readDB().marketingConfig);
  if (!until) return res.sendStatus(409);
  res.set('Cache-Control','no-store').json({until});
});
app.post('/api/marketing/meta-events',optionalAuth,(req,res)=>{
  if(req.is('application/json') && req.get('sec-fetch-site')==='same-origin' &&
     Number(req.get('content-length'))<=16384){
    try { void metaConversions.storefront(req,()=>readDB().marketingConfig); } catch {}
  }
  res.sendStatus(204);
});
app.get('/api/site-content/about/teaser', (req, res) => {
  const sections = about.staticAboutSections();
  res.set('Cache-Control','no-cache').json({ html:about.renderTeaser(sections,req.locale) });
});
// Retired editor: return 404 rather than the generic storefront HTML fallback.
app.use('/api/admin/site-content/about', (req,res)=>res.sendStatus(404));
installTutorialRoutes(app, { fullAdminOnly, readDB, writeDB, publicIndex: getTutorialIndex, uploadThumbnail: uploadProductImage });
require('./gallery-drive').installGallery(app,{directory:path.join(DATA_DIR,'public-gallery-cache'),fullAdminOnly,
  sessionValid:hash=>{const db=readDB();const actor=resolveSession(db,(db.sessions||[]).find(row=>row.tokenHash===hash&&row.audience!=='crm'));return actor?.role==='admin';},
  rateLimit:createRateLimiter({windowMs:60_000,max:4,scope:'gallery-sync'})});

function productOptionError(fr, en) {
  invalidProduct(I18n.language()==='en' ? en : fr);
}

function normalizeProductTemplatePayload(body, existing = {}) {
  const canvasTracingDefault=body.canvasTracingDefault ?? existing.canvasTracingDefault ?? 'pretraced';
  productOptions.validateTracing(canvasTracingDefault,productOptionError);
  for (const field of ['sizeOptions','addOns']) {
    if (body[field] !== undefined) productOptions.validateChoices(body[field],productOptionError,field);
  }
  return {
    canvasTracingDefault,
    translations: normalizeTranslations(body.translations,existing.translations),
    name: String(body.name ?? existing.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
    includes: normalizeProductIncludes(body.includes ?? existing.includes),
    ...(body.includedItems===undefined?{}:{includedItems:validateIncludedItems(body.includedItems)}),
    sizeOptions: normalizeProductChoices(body.sizeOptions ?? existing.sizeOptions, 'size', existing.sizeOptions),
    addOns: normalizeProductChoices(body.addOns ?? existing.addOns, 'addon', existing.addOns)
  };
}
app.get('/api/admin/product-templates', adminOnly, (req, res) => {
  const db = readDB();
  res.json((db.productTemplates || []).slice().sort((a,b) => String(a.name).localeCompare(String(b.name), 'fr')));
});
app.post('/api/admin/product-templates', adminOnly, (req, res) => {
  const db = readDB();
  let template;
  try { template = { id: Date.now(), ...normalizeProductTemplatePayload(req.body), createdAt: new Date().toISOString() }; }
  catch (error) { if (error.productValidation) return res.status(400).json({error:error.message}); throw error; }
  if (!template.name) return res.status(400).json({ error: I18n.t('Nom du modèle requis') });
  db.productTemplates = db.productTemplates || [];
  db.productTemplates.push(template);
  writeDB(db);
  res.json({ success: true, template });
});
app.put('/api/admin/product-templates/:id', adminOnly, (req, res) => {
  const db = readDB();
  const index = db.productTemplates.findIndex(template => String(template.id) === req.params.id);
  if (index < 0) return res.status(404).json({ error:I18n.t('Modèle non trouvé') });
  const previous = db.productTemplates[index];
  let template;
  try {
    template = { ...previous, ...normalizeProductTemplatePayload(req.body, previous), updatedAt:new Date().toISOString() };
  } catch (error) {
    if (error.productValidation) return res.status(400).json({ error:error.message });
    throw error;
  }
  if (!template.name) return res.status(400).json({ error:I18n.t('Nom du modèle requis') });
  db.productTemplates[index] = template;
  writeDB(db);
  res.json({ success:true, template });
});
app.delete('/api/admin/product-templates/:id', adminOnly, (req, res) => {
  const db = readDB();
  const id = req.params.id;
  if (!db.productTemplates.some(template => String(template.id) === id)) return res.status(404).json({ error:I18n.t('Modèle non trouvé') });
  db.kits = db.kits.map(kit => String(kit.optionTemplateId) === id ?
    productOptions.applyLink(db, kit, {optionTemplateId:null}, productOptionError) : kit);
  db.productTemplates = db.productTemplates.filter(template => String(template.id) !== id);
  writeDB(db);
  res.json({ success: true });
});

// Kits CRUD
function adminKitPayload(req,existing={}){
  const body={...(req.body||{})};
  const canInventory=req.session?.role==='admin'||(req.session?.permissions||[]).includes('inventory');
  if(!canInventory){
    delete body.stockQty;
    delete body.lowStockThreshold;
    delete body.trackInventory;
    delete body.inStock;
  }
  return normalizeKitPayload(body,existing);
}
function saveAdminKit(req,res) {
  const db=readDB(), editing=Boolean(req.params.id);
  const index=editing ? db.kits.findIndex(kit=>kit.id===Number(req.params.id)) : -1;
  if (editing && index<0) return res.status(404).json({error:I18n.t('Non trouvé')});
  const previous=db.kits[index] || {};
  if (!editing && (!String(req.body.name || '').trim() || req.body.price == null || req.body.price === '')) return res.status(400).json({error:I18n.t('Nom et prix requis')});
  let payload, linked;
  try {
    const {optionTemplateId, optionOverrides, canvasOptionsEnabled, optionTemplateName, manualInStock, copyRequestKey, ...fields} = req.body || {};
    linked=productOptions.applyLink(db, previous, req.body, productOptionError);
    if (fields.canvasTracingDefault !== undefined) productOptions.validateTracing(fields.canvasTracingDefault, productOptionError);
    if (fields.price !== undefined && (fields.price === '' || fields.price === null || !validPrice(fields.price))) productOptionError('Prix invalide', 'Invalid price');
    for (const field of ['active','visible']) {
      if (fields[field] !== undefined && typeof fields[field] !== 'boolean') productOptionError('Statut invalide','Invalid status');
    }
    if (linked.optionTemplateId) {
      for (const field of ['sizeOptions','addOns','canvasTracingDefault']) {
        if (!linked.optionOverrides.includes(field)) delete fields[field];
      }
      if (!linked.optionOverrides.includes('sizeOptions')) delete fields.defaultSizeId;
    }
    for (const field of ['sizeOptions','addOns']) {
      if (fields[field] !== undefined) productOptions.validateChoices(fields[field],productOptionError,field);
    }
    if (fields.active !== undefined && Object.hasOwn(linked,'enabled')) fields.enabled=fields.active;
    payload=adminKitPayload({body:fields,session:req.session},linked);
    if (fields.defaultSizeId === undefined && linked.defaultSizeId) payload.defaultSizeId=linked.defaultSizeId;
  }
  catch (error) { if (error.productValidation) return res.status(400).json({error:error.message}); throw error; }
  const id=previous.id ?? (Math.max(0,...db.kits.map(kit=>kit.id))+1);
  const kit={...linked,...payload,id,createdAt:previous.createdAt || new Date().toISOString(),updatedAt:new Date().toISOString()};
  if (editing) db.kits[index]=kit; else db.kits.push(kit);
  writeDB(db);
  res.json({success:true,kit:productOptions.resolveKit(db,kit)});
}
function bulkProductRequest(req, res, applying) {
  try {
    const {ids, patch, token} = req.body || {};
    const db = readDB();
    const plan = productOptions.planBulk(db, ids, patch, normalizeProductChoices, productOptionError);
    const preview = productOptions.previewToken(plan, patch, req.session.email);
    if (!applying) return res.json({
      token:preview,
      products:plan.map(({kit,changes}) => ({id:kit.id,name:I18n.field(kit,'name'),changes}))
    });
    if (token !== preview) return res.status(409).json({
      error:I18n.language()==='en' ? 'The catalog or selection changed. Preview the edit again.' : 'Le catalogue ou la sélection a changé. Actualisez l’aperçu.'
    });
    const updates = new Map(plan.filter(row => row.changes.length).map(({next}) =>
      [next.id, {...next,updatedAt:new Date().toISOString()}]));
    if (updates.size) {
      db.kits = db.kits.map(kit => updates.get(kit.id) || kit);
      writeDB(db);
    }
    return res.json({updated:updates.size});
  } catch (error) {
    if (error.productValidation) return res.status(400).json({error:error.message});
    if (error.code === 'DB_CONFLICT') return res.status(409).json({
      error:I18n.language()==='en' ? 'The catalog changed. Preview the edit again.' : 'Le catalogue a changé. Actualisez l’aperçu.'
    });
    throw error;
  }
}
app.post('/api/admin/kits/bulk/preview', adminOnly, (req, res) => bulkProductRequest(req, res, false));
app.post('/api/admin/kits/bulk/apply', adminOnly, (req, res) => bulkProductRequest(req, res, true));
// Copy from the stored record so discounts, translated API responses and editor defaults
// cannot change the source configuration. Only catalog fields belong to a new listing.
app.post('/api/admin/kits/:id/duplicate', adminOnly, (req, res) => {
  const db = readDB();
  const source = db.kits.find(kit => kit.id === Number(req.params.id));
  if (!source) return res.status(404).json({error:I18n.t('Non trouvé')});
  const {name, englishName = '', image, requestId} = req.body || {};
  const fail = (fr,en) => res.status(400).json({error:req.locale === 'en' ? en : fr});
  if (typeof requestId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)) {
    return fail('Demande de copie invalide.','Invalid copy request.');
  }
  if ([name,englishName].some(value => typeof value !== 'string' || value.trim().length > 160 || /[<>]/.test(value)) || !name.trim()) {
    return fail('Entrez un nom de produit valide.','Enter a valid product name.');
  }
  if (typeof image !== 'string' || !/^\/uploads\/[a-z0-9_-]+\.webp$/i.test(image) ||
      !fs.existsSync(path.join(PRODUCT_UPLOADS_DIR,path.basename(image)))) {
    return fail('Téléversez une photo pour le nouveau produit.','Upload a photo for the new product.');
  }
  const prefix = source.id + '/' + requestId + '/';
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([name.trim(),englishName.trim(),image])).digest('hex');
  const key = prefix + fingerprint;
  const existing = db.kits.find(kit => kit.copyRequestKey?.startsWith(prefix));
  if (existing) {
    if (existing.copyRequestKey !== key) return res.status(409).json({error:req.locale === 'en' ?
      'This copy has already been published. Open it in Products to make further changes.' :
      'Cette copie est déjà publiée. Ouvrez-la dans Produits pour la modifier.'});
    return res.json({id:existing.id});
  }
  const copy = {};
  for (const field of ['price','compareAtPrice','categoryId','categoryIds','description','shortDesc',
    'includes','includedItems','sizeOptions','addOns','defaultSizeId','canvasTracingDefault',
    'optionTemplateId','optionOverrides','productFacts','difficulty','stockQty','trackInventory','lowStockThreshold','inStock','featured']) {
    if (Object.hasOwn(source,field)) copy[field] = source[field];
  }
  const en = {name:englishName.trim() || name.trim()};
  for (const field of ['description','shortDesc','includes','difficulty']) {
    if (Object.hasOwn(source.translations?.en || {},field)) en[field] = source.translations.en[field];
  }
  const now = new Date().toISOString();
  const id = Math.max(0,...db.kits.map(kit => kit.id)) + 1;
  db.kits.push({...copy,id,name:name.trim(),translations:{en},image,images:[image],
    active:true,visible:true,copyRequestKey:key,createdAt:now,updatedAt:now});
  writeDB(db);
  res.status(201).json({id});
});
app.post('/api/admin/kits', adminOnly, saveAdminKit);
app.put('/api/admin/kits/:id', adminOnly, saveAdminKit);
app.delete('/api/admin/kits/:id', adminOnly, (req, res) => { const db=readDB(); db.kits=db.kits.filter(k=>k.id!==parseInt(req.params.id)); writeDB(db); res.json({success:true}); });

require('./manual-tickets').install({app,adminOnly,readDB,writeDB,ensureBookingTickets,deliverBookingTickets});
// Events CRUD
app.get('/api/admin/events', adminOnly, async (req, res) => {
  await reconcileExpiredEventSeatHolds();
  const session = getSession(req);
  if (!sessionHasAdminPermission(session,['public_events','events'])) return res.sendStatus(session ? 403 : 401);
  const db = readDB();
  res.json((db.events || []).sort((a,b) => new Date((b.date || '') + 'T' + (b.time || '00:00')) - new Date((a.date || '') + 'T' + (a.time || '00:00'))));
});
app.post('/api/admin/events', adminOnly, (req, res) => {
  const db = readDB();
  const { title, date } = req.body;
  if (!title || !date) return res.status(400).json({ error: I18n.t('Titre et date requis') });
  let eventFields;
  try { eventFields = normalizeEventPayload(req.body); }
  catch (error) { return res.status(400).json({ error:error.message }); }
  const ev = { id: nextEventId(db), uid: newEventUid(), ...eventFields, createdAt: new Date().toISOString() };
  if (!db.events) db.events = [];
  db.events.push(ev);
  writeDB(db);
  res.json({ success: true, event: ev });
});
app.put('/api/admin/events/:id', adminOnly, (req, res) => {
  const db = readDB();
  const i = (db.events || []).findIndex(e => e.id === parseInt(req.params.id));
  if (i === -1) return res.status(404).json({ error: I18n.t('Non trouvé') });
  let eventFields;
  try { eventFields = normalizeEventPayload(req.body, db.events[i]); }
  catch (error) { return res.status(400).json({ error:error.message }); }
  db.events[i] = { ...db.events[i], ...eventFields, id: db.events[i].id };
  writeDB(db);
  res.json({ success: true, event: db.events[i] });
});
app.delete('/api/admin/events/:id', adminOnly, (req, res) => {
  const db=readDB(),event=(db.events||[]).find(e=>e.id===parseInt(req.params.id));
  if(!event)return res.sendStatus(404);
  if(Number(event.bookedSpots)>0||(db.bookings||[]).some(booking=>bookingBelongsToEvent(booking,event)))return res.status(409).json({error:req.locale==='en'?'An event with bookings must be retained. Cancel or unpublish it instead.':'Un événement avec des réservations doit être conservé. Annulez-le ou dépubliez-le.'});
  db.events=(db.events||[]).filter(e=>e!==event);writeDB(db);res.json({success:true});
});
app.get('/api/admin/bookings', adminOnly, (req, res) => {
  const db = readDB();
  const changed = ensureAllBookingTickets(db); if (changed) writeDB(db);
  res.json((db.bookings || [])
    .map(b => ({ ...b, event: findEventForBooking(db, b) }))
    .filter(b => b.event)
    .sort((a,b) => new Date(b.bookedAt) - new Date(a.bookedAt))
    .map(b=>req.session.role==='admin'?b:require('./admin-public-events').attendanceBooking(b,req.session.permissions?.includes('orders'))));
});
function updateBookingAttendanceStatus(booking) {
  const checked = (booking.tickets || []).filter(ticket => ticket.status === 'checked_in').reduce((sum,ticket) => sum + Math.max(1,parseInt(ticket.admissions)||1), 0);
  booking.checkedInCount = checked;
  booking.status = checked === 0 ? 'confirmée' : (checked >= Math.max(1,parseInt(booking.guests)||1) ? 'présente' : 'arrivée partielle');
  booking.updatedAt = new Date().toISOString();
}
app.post('/api/admin/tickets/check-in', adminOnly, (req, res) => {
  const db = readDB(); const record = findTicketRecord(db, req.body.code);
  if (!record) return res.status(404).json({ error:I18n.t('Billet introuvable') });
  if (!record.event || record.event.status === 'cancelled') return res.status(400).json({ error:I18n.t('Cet événement est annulé ou indisponible') });
  if (record.ticket.status === 'cancelled') return res.status(400).json({ error:I18n.t('Ce billet a été annulé') });
  if (record.ticket.status === 'checked_in') return res.status(409).json({ error:I18n.t('Ce billet a déjà été validé'), record:publicTicketRecord(record) });
  record.ticket.status = 'checked_in'; record.ticket.checkedInAt = new Date().toISOString(); record.ticket.checkedInBy = req.session.email || 'admin';
  updateBookingAttendanceStatus(record.booking); writeDB(db);
  res.json({ success:true, record:publicTicketRecord(record) });
});
app.patch('/api/admin/tickets/:ticketId', adminOnly, (req, res) => {
  const db = readDB(); const record = findTicketRecord(db, req.params.ticketId);
  if (!record) return res.status(404).json({ error:I18n.t('Billet introuvable') });
  const checkedIn = req.body.checkedIn === true || req.body.checkedIn === 'true';
  if (checkedIn && (!record.event || record.event.status === 'cancelled')) return res.status(400).json({ error:I18n.t('Cet événement est annulé ou indisponible') });
  if (record.ticket.status === 'cancelled') return res.status(400).json({ error:I18n.t('Ce billet a été annulé') });
  record.ticket.status = checkedIn ? 'checked_in' : 'valid';
  record.ticket.checkedInAt = checkedIn ? new Date().toISOString() : '';
  record.ticket.checkedInBy = checkedIn ? (req.session.email || 'admin') : '';
  updateBookingAttendanceStatus(record.booking); writeDB(db);
  res.json({ success:true, record:publicTicketRecord(record) });
});
app.post('/api/admin/bookings/:id/resend-ticket', adminOnly, async (req, res) => {
  const db = readDB(); const booking = (db.bookings || []).find(item => String(item.id) === String(req.params.id));
  if (!booking) return res.status(404).json({ error:I18n.t('Réservation introuvable') });
  const event = findEventForBooking(db, booking);
  if (!event) return res.status(404).json({ error:I18n.t('Événement introuvable') });
  ensureBookingTickets(db, booking);
  writeDB(db);
  const result = await deliverBookingTickets(booking, event, 'resend');
  const latestDB = readDB(); const savedBooking = (latestDB.bookings || []).find(item => String(item.id) === String(booking.id));
  if (savedBooking) { savedBooking.emailDelivery = booking.emailDelivery; writeDB(latestDB); }
  if (result.status !== 'sent') return res.status(503).json({ error:result.error || I18n.t('Courriel non envoyé'), emailStatus:result.status });
  res.json({ success:true, emailStatus:result.status, booking:req.session.role==='admin'?booking:require('./admin-public-events').attendanceBooking(booking) });
});
app.get('/api/admin/event-requests', adminOnly, async (req, res) => {
  const session = getSession(req);
  if (!hasRefundPermission(session,'event')) return res.sendStatus(session ? 403 : 401);
  for (const item of readDB().eventRequests || []) await syncPendingEventRefunds(item);
  const db = readDB();
  res.json((db.eventRequests||[]).map(item=>item.quoteRefundStatus==='refunded'?{...item,status:'remboursée',quotePaymentStatus:'refunded'}:item.quotePaymentStatus==='paid'?{...item,status:'payée'}:item).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)));
});
app.patch('/api/admin/event-requests/:id', adminOnly, async (req, res) => {
  const db = readDB();
  const i = (db.eventRequests || []).findIndex(r => r.id === parseInt(req.params.id));
  if (i === -1) return res.status(404).json({ error: I18n.t('Non trouvé') });
  const current = db.eventRequests[i];
  if(crmEditConflict(req,current))return res.sendStatus(409);
  const permitted=req.session.role==='admin'||req.session.permissions?.includes('events')||
    sessionHasCrmManagerAccess(req.session)||String(current.crm?.owner||'').toLowerCase()===req.session.email.toLowerCase();
  if(!permitted)return res.sendStatus(403);
  const allowedStatuses = ['nouvelle','en étude','contactée','devis préparé','paiement prêt','fermée'];
  const requestedStatus = allowedStatuses.includes(String(req.body.status || '')) ? String(req.body.status) : current.status;
  const nextStatus = current.quoteRefundStatus==='refunded'||current.quotePaymentStatus==='refunded' ? 'remboursée' : current.quotePaymentStatus==='paid'||current.quotePaymentStatus==='refund_pending' ? 'payée' : requestedStatus;
  if(requestedStatus==='fermée'&&current.status!=='fermée'&&(current.quoteRevision||current.paymentReference||current.quotePaymentSetup)){
    return res.status(409).json({error:I18n.t('Résolvez la tentative de paiement avant de fermer le devis.')});
  }
  const financialLocked=Boolean(current.paymentTokenHash||current.quoteSnapshot||current.quotePaidAt||current.quotePaymentSetup||current.paymentReference)||['paid','refund_pending','refunded'].includes(String(current.quotePaymentStatus||''));
  const pricing=financialLocked?{
    quoteSubtotal:money(current.quoteSubtotal??current.quoteAmount??0),quoteShipping:money(current.quoteShipping||0),quoteTaxTotal:money(current.quoteTaxTotal||0),
    quoteTaxLines:Array.isArray(current.quoteTaxLines)?current.quoteTaxLines:[],quoteTaxProvince:current.quoteTaxProvince||'',quoteTaxRate:Number(current.quoteTaxRate||0),
    quoteAmount:money(current.quoteAmount||0),quoteAddress:eventQuoteAddress(current)
  }:eventQuotePricing(db,current,req.body||{});
  if(pricing.error)return res.status(400).json({error:pricing.error});
  db.eventRequests[i] = {
    ...current,
    ...pricing,
    status:nextStatus,
    adminNote:String(req.body.adminNote ?? current.adminNote ?? '').trim().slice(0, 3000),
    quoteDescription:financialLocked?current.quoteDescription:String(req.body.quoteDescription ?? current.quoteDescription ?? '').trim().slice(0, 3000),
    quoteStage:current.quoteRevision&&requestedStatus==='fermée'?'cancelled':current.quoteStage,
    updatedAt:new Date().toISOString()
  };
  applyEventQuotePricing(db.eventRequests[i],pricing);
  const workflowRequest=db.eventRequests[i];
  if (!financialLocked && (nextStatus === 'devis préparé' || pricing.quoteSubtotal > 0)) crmCore.syncEventWorkflow(db, workflowRequest.id, 'quote_drafted', req.session.email || 'admin');
  else if (nextStatus === 'contactée') crmCore.syncEventWorkflow(db, workflowRequest.id, 'contacted', req.session.email || 'admin');
  writeDB(db);
  if (nextStatus === 'payée') await syncEventRequestCalendar(workflowRequest.id);
  res.json({ success: true, request: db.eventRequests[i] });
});
app.post('/api/admin/event-requests/:id/quote-preview',adminOnly,(req,res)=>{
  const db=readDB(),request=(db.eventRequests||[]).find(item=>item.id===parseInt(req.params.id));
  if(!request)return res.status(404).json({error:I18n.t('Demande non trouvée')});
  if(!canManageEventQuote(db,req.session,request))return res.status(403).json({error:I18n.t('Ce prospect ne vous est pas assigné')});
  const projectMode=req.session.audience==='crm'&&Object.hasOwn(req.body||{},'projectVersion');
  let input=req.body||{};
  if(projectMode){try{input=projects.quoteInput(request,input);}catch(error){if(!error.status)throw error;return res.status(error.status).json({error:req.locale==='fr'?error.fr||error.message:error.message});}}
  const pricing=eventQuotePricing(db,request,input);
  if(pricing.error)return res.status(400).json({error:pricing.error});
  if(pricing.quoteSubtotal<0.5)return res.status(400).json({error:I18n.t('Entrez un montant de devis valide')});
  if(commerceCore.isCanada(pricing.quoteAddress.country)&&!commerceCore.normalizeProvince(pricing.quoteAddress.province))return res.status(400).json({error:I18n.t('Une province canadienne valide est requise pour calculer les taxes')});
  if(req.session.audience==='crm') {
    const draft = applyEventQuotePricing({...request,...(projectMode?input.requestDetails:{})},pricing);
    if(projectMode){draft.locale=input.quoteLanguage;draft.quoteProject={version:request.crmProjectDraft.version,lines:structuredClone(request.crmProjectDraft.lines)};}else delete draft.quoteProject;
    draft.quoteRevision=(Number(request.quoteRevision)||0)+1;
    draft.quoteDescription=legal.text(input.quoteDescription,3000);
    draft.quoteDetails=eventQuoteDetails(input.quoteDetails);
    const snapshot=buildEventQuoteSnapshot(db,draft);
    res.set('Cache-Control','private, no-store');
    return res.json({success:true,...pricing,proposal:{fr:agreements.agreementBody(snapshot,'fr',request.reference),en:agreements.agreementBody(snapshot,'en',request.reference)}});
  }
  return res.json({success:true,...pricing});
});
const eventQuoteOperations = new Set();
let eventQuoteWorkerStarted=false;
const eventQuoteDelivery=require('./event-quote-delivery').createQuoteDelivery({
  read:readDB,mutate:mutateDB,claim:claimEventQuoteOperation,send:sendEventQuotePaymentLinkEmail,
  enabled:()=>process.env.ARTY_CRM_ENABLED==='1'&&process.env.ARTY_CRM_TRANSACTIONAL_EMAIL==='1'&&process.env.ARTY_CRM_MAIL_DISABLED!=='1',
  onSent:(db,row,actor)=>crmCore.syncEventWorkflow(db,row.id,'quote_sent',actor,{reopen:true}),
  log:(event,status)=>console.log('[event-quote-delivery]',event,status)
});
function startEventQuoteDelivery(){
  if(eventQuoteWorkerStarted)return;
  eventQuoteWorkerStarted=true;
  eventQuoteDelivery.start();
}
function queueEventQuoteEmail(session){
  return session.audience==='crm'&&crmEmailAllowed(session)&&process.env.ARTY_CRM_MAIL_DISABLED!=='1'&&
    (process.env.ARTY_CRM_QUOTE_EMAIL_QUEUE==='1'||(eventQuoteWorkerStarted&&process.env.ARTY_CRM_QUOTE_EMAIL_QUEUE!=='0'));
}
function quoteIssueResponse(request,session,linkReused,emailStatus){
  // Legacy admin needs its old response shape. CRM only uses the link and
  // status; avoid returning megabytes of customer Studio images and history.
  const record=session.audience==='crm'?{id:request.id,reference:request.reference,quoteRevision:request.quoteRevision,
    quoteStage:request.quoteStage,updatedAt:request.updatedAt}:request;
  return {success:true,request:record,paymentLink:request.paymentLinkUrl,linkReused,emailStatus};
}

function canManageEventQuote(db, session, request) {
  if (!session) return false;
  if (session.audience === 'crm') return crmStandalone.eventAccess(db,session,request);
  return crmAccess.has(session,'events') || sessionHasCrmManagerAccess(session) ||
    crmAccess.emailKey(request.crm?.owner) === crmAccess.emailKey(session.email);
}

function eventQuoteDetails(input) {
  return ['company','duration','facilitation','included','conditions','conditionsEn','experience','experienceEn',
    'paymentTerms','paymentTermsEn','cancellations','cancellationsEn','responsibilities','responsibilitiesEn'].reduce((result,key)=>{
    result[key]=legal.text(input?.[key],/^(conditions|paymentTerms|cancellations|responsibilities)/.test(key)?2800:500);
    return result;
  },{});
}

function claimEventQuoteOperation(id) {
  const key = String(id);
  if (eventQuoteOperations.has(key)) return null;
  eventQuoteOperations.add(key);
  return () => eventQuoteOperations.delete(key);
}

function eventQuotePaymentKey(request) {
  return JSON.stringify([request.paymentTokenHash,request.paymentReference,request.quotePaymentSetup?.key,request.quoteAmount,request.crmQuotePaymentEnvironment||'',request.quoteRevision||0]);
}

function preserveEventQuoteRevision(request) {
  if (!request.paymentTokenHash && !request.quoteRevision && !request.quoteAgreement) return;
  (request.quoteHistory ||= []).push({
    revision:request.quoteRevision || 1,
    stage:request.quoteStage || request.quotePaymentStatus,
    supersededAt:new Date().toISOString(),
    snapshot:publicEventQuoteView(request),
    ...(request.quoteSnapshot?{legalSnapshot:structuredClone(request.quoteSnapshot)}:{}),
    ...(request.quoteAgreement ? {agreement:request.quoteAgreement} : {}),
    ...(request.quoteContactResponse ? {response:request.quoteContactResponse} : {})
  });
}

async function retireEventQuoteAttempt(request) {
  if((request.paymentReference||request.quotePaymentSetup)&&!crmEventModeMatches(request,stripeEnvironment()))
    return {blocked:true,error:I18n.t('Le statut de ce paiement doit être vérifié par ARTY.')};
  if (!request.paymentReference && !request.quotePaymentSetup) {
    if (['pending','processing','paid','refund_pending','refunded'].includes(request.quotePaymentStatus)) {
      return {blocked:true,error:I18n.t('Le statut de ce paiement doit être vérifié par ARTY.')};
    }
    return {};
  }
  if (!request.paymentReference && !stripeState.canRetryOperation(request.quotePaymentSetup?.createdAt)) {
    return {blocked:true,error:I18n.t('Le statut de ce paiement doit être vérifié par ARTY.')};
  }
  let intent = request.paymentReference ? await retrieveStripePaymentIntent(request.paymentReference) :
    await createStripePaymentIntentForEventQuote(request);
  if (!eventMatchesIntent(request,intent)) return {blocked:true,error:I18n.t('Paiement non associé à ce devis')};

  if (['requires_payment_method','requires_confirmation','requires_action'].includes(intent.status)) {
    try {
      intent = await stripeRequest('POST',`/v1/payment_intents/${encodeURIComponent(intent.id)}/cancel`,{
        cancellation_reason:'abandoned'
      },{'Idempotency-Key':'arty-retire-event-intent-'+intent.id});
    } catch {
      // Payment confirmation can win the race against cancellation at Stripe.
      // Resolve the current provider state before deciding whether to rotate.
      intent = await retrieveStripePaymentIntent(intent.id);
    }
  }
  if (!eventMatchesIntent(request,intent)) return {blocked:true,error:I18n.t('Paiement non associé à ce devis')};
  if (intent.status === 'canceled') return {intentId:intent.id};
  if (['succeeded','processing','requires_capture'].includes(intent.status)) {
    const db = readDB();
    const latest = paymentTarget(db,'event',request.id);
    if (latest && eventQuotePaymentKey(latest) === eventQuotePaymentKey(request)) {
      const synced = syncEventRequestFromStripePaymentIntent(db,intent,'quote-replacement');
      if (synced) writeDB(db);
      if (synced?.quotePaidAt && !synced.paymentResolution?.required) {
        await syncEventRequestCalendar(synced.id);
        await deliverEventQuotePaidEmail(synced.id);
      }
    }
  }
  return {blocked:true,error:I18n.t('Le paiement de ce devis doit être résolu avant de le remplacer.')};
}

app.post('/api/admin/event-requests/:id/agreement-cancellation',fullAdminOnly,async(req,res)=>{
  const initial=paymentTarget(readDB(),'event',req.params.id);
  const reason=legal.text(req.body?.reason,600);
  if(!initial?.quoteRevision||!reason)return res.sendStatus(400);
  if(initial.quotePaidAt||initial.quoteStage==='cancelled')return res.sendStatus(409);
  const release=claimEventQuoteOperation(initial.id);
  if(!release)return res.sendStatus(409);
  try{
    const retired=await retireEventQuoteAttempt(initial);
    if(retired.blocked)return res.status(409).json({error:retired.error});
    const session=getSession(req),db=readDB(),request=paymentTarget(db,'event',initial.id);
    if(session?.role!=='admin')return res.sendStatus(403);
    if(!request||request.quotePaidAt||eventQuotePaymentKey(request)!==eventQuotePaymentKey(initial))return res.sendStatus(409);
    if(retired.intentId){
      request.paymentReference=retired.intentId;
      request.quotePaymentStatus='cancelled';
    }
    request.status='fermée';
    request.quoteStage='cancelled';
    request.updatedAt=new Date().toISOString();
    legal.audit(db,'event-proposal-cancelled',session.email,{reference:request.reference,revision:request.quoteRevision,reason});
    writeDB(db);
    try{
      const lang=request.quoteAgreement?.language||request.locale;
      await sendTransactionalEmail({to:request.email,replyTo:'events',idempotencyKey:'event-cancelled-'+request.id+'-'+request.quoteRevision,
        subject:legal.t(lang,'Proposition annulée — ','Proposal cancelled — ')+request.reference,
        text:legal.t(lang,'Cette proposition a été annulée. Communiquez avec nous pour toute question.',
          'This proposal has been cancelled. Contact us with any questions.'),
        attachments:await contractAttachments(request.quoteAgreement)});
    }catch(error){console.error('Quote cancellation delivery failed:',error.name);}
    res.json(publicEventQuoteView(request));
  }catch(error){
    console.error('Quote cancellation verification failed:',error.name);
    res.sendStatus(502);
  }finally{release();}
});

app.post('/api/admin/event-requests/:id/payment-link', adminOnly, async (req, res) => {
  let db = readDB();
  let request = (db.eventRequests || []).find(item => item.id === parseInt(req.params.id));
  if (!request) return res.status(404).json({ error:I18n.t('Demande non trouvée') });
  if(!canManageEventQuote(db,req.session,request)){
    return res.status(403).json({error:I18n.t('Ce prospect ne vous est pas assigné')});
  }
  const crmMode=req.session.audience==='crm'?crmPaymentMode(stripeEnvironment()):'';
  if(req.session.audience==='crm'&&!crmMode)return res.sendStatus(503);
  if (!isStripeEnabled()) return res.status(503).json({ error:I18n.t('Stripe doit être configuré avant de créer un lien de paiement') });
  if(['paid','refund_pending','refunded'].includes(String(request.quotePaymentStatus||'')))return res.status(409).json({error:I18n.t('Ce devis est déjà payé ou en cours de remboursement')});
  const projectMode=req.session.audience==='crm'&&Object.hasOwn(req.body||{},'projectVersion');
  let input=req.body||{};
  if(projectMode){try{input=projects.quoteInput(request,input);}catch(error){if(!error.status)throw error;return res.status(error.status).json({error:req.locale==='fr'?error.fr||error.message:error.message});}}
  const pricing=eventQuotePricing(db,request,input);
  if (pricing.error) return res.status(400).json({error:pricing.error});
  if (pricing.quoteSubtotal < 0.5 || pricing.quoteAmount < 0.5) return res.status(400).json({ error:I18n.t('Entrez un montant de devis valide') });
  if(commerceCore.isCanada(pricing.quoteAddress.country)&&!commerceCore.normalizeProvince(pricing.quoteAddress.province))return res.status(400).json({error:I18n.t('Une province canadienne valide est requise pour calculer les taxes')});
  const operation = claimEventQuoteOperation(request.id);
  if (!operation) return res.status(409).json({error:I18n.t('Une opération de paiement est déjà en cours.')});
  try {
    const retired = await retireEventQuoteAttempt(request);
    if (retired.blocked) return res.status(409).json({error:retired.error});
    const latestSession=getSession(req);
    if(!latestSession)return res.sendStatus(401);
    db = readDB();
    const latestRequest = paymentTarget(db,'event',request.id);
    if (!latestRequest || latestRequest.quotePaidAt || eventQuotePaymentKey(latestRequest) !== eventQuotePaymentKey(request)) {
      return res.status(409).json({error:I18n.t('Le paiement du devis a changé. Actualisez la demande.')});
    }
    if(!canManageEventQuote(db,latestSession,latestRequest)){
      return res.sendStatus(403);
    }
    request = latestRequest;
    if(projectMode){try{projects.quoteInput(request,req.body);}catch(error){return res.status(error.status||409).json({error:req.locale==='fr'?error.fr||error.message:error.message});}}
    if (retired.intentId) (request.quotePaymentAttempts ||= []).push({
      reference:retired.intentId, amount:request.quoteAmount, status:'canceled',
      revision:request.quoteRevision || 1, retiredAt:new Date().toISOString()
    });
    const reusableToken=projectMode?reusableEventQuoteToken(request,crmMode):'';
    preserveEventQuoteRevision(request);
    const priorLocale=request.locale;
    if(projectMode){
      request.locale=input.quoteLanguage;
      if(projects.publishRequestDetails(request))crmAudit.record(db,latestSession,'event.details.published','event:'+request.id,{revision:(Number(request.quoteRevision)||0)+1});
      request.quoteProject={version:request.crmProjectDraft.version,lines:structuredClone(request.crmProjectDraft.lines)};
    }else delete request.quoteProject;
    applyEventQuotePricing(request,pricing);
    request.quoteDescription = String(input.quoteDescription ?? request.quoteDescription ?? '').trim().slice(0, 3000);
    request.adminNote = String(input.adminNote ?? request.adminNote ?? '').trim().slice(0, 3000);
    const rawToken = reusableToken||crypto.randomBytes(30).toString('hex');
    request.paymentTokenHash = hashToken(rawToken);
    request.paymentLinkCreatedAt = new Date().toISOString();
    if(!reusableToken){
      request.paymentLinkExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    }
    if(!reusableToken||priorLocale!==request.locale){
      request.paymentLinkUrl = `${normalizePublicUrl()}/?lang=${request.locale==='en'?'en':'fr'}#/event-quote/${rawToken}`;
    }
    request.quoteRevision = (Number(request.quoteRevision) || (request.quoteHistory?.length ? 1 : 0)) + 1;
    request.quoteStage = 'sent';
    delete request.quoteConfirmedAt;
    delete request.quoteViewedAt;
    delete request.quoteAgreement;
    delete request.quoteContactResponse;
    request.paymentReference = '';
    delete request.paymentLastEventCreated;
    delete request.paymentLastSyncedAt;
    delete request.paymentLastSource;
    delete request.paymentResolution;
    delete request.quotePaymentSetup;
    request.quotePaymentStatus = 'ready';
    request.status = 'paiement prêt';
    request.updatedAt = new Date().toISOString();
    request.quoteDetails = eventQuoteDetails(input.quoteDetails);
    if(latestSession.audience==='crm'){
      request.crmQuotePaymentEnvironment=crmMode;
      request.crmTestQuote=crmMode==='test';
      request.paymentEnvironment=crmMode;
      request.isTest=crmMode==='test';
    }else{
      delete request.crmQuotePaymentEnvironment;
      request.crmTestQuote=false;
    }
    request.quoteSnapshot=buildEventQuoteSnapshot(db,request);
    const queued=queueEventQuoteEmail(latestSession);
    request.quoteEmailDelivery={status:queued?'queued':'pending',revision:request.quoteRevision,actor:latestSession.email||'admin',queuedAt:new Date().toISOString()};
    writeDB(db);
    if(queued){
      res.json(quoteIssueResponse(request,latestSession,Boolean(reusableToken),'queued'));
      // The lock is released by finally before this job can start.
      if(eventQuoteWorkerStarted)eventQuoteDelivery.kick();
      return;
    }
    const emailResult = crmEmailAllowed(latestSession)?await sendEventQuotePaymentLinkEmail(request):{status:'disabled'};
    const latest = readDB();
    const saved = (latest.eventRequests || []).find(item => item.id === request.id);
    if (saved && saved.paymentTokenHash === request.paymentTokenHash && saved.quoteRevision===request.quoteRevision) {
      saved.quoteEmailDelivery = { status:emailResult.status, revision:request.quoteRevision, providerId:emailResult.id || '', error:emailResult.error || '', sentAt:emailResult.status === 'sent' ? new Date().toISOString() : '' };
      if (emailResult.status === 'sent') crmCore.syncEventWorkflow(latest, saved.id, 'quote_sent', req.session.email || 'admin', { reopen:true });
      writeDB(latest);
    }
    res.json(quoteIssueResponse(saved||request,latestSession,Boolean(reusableToken),emailResult.status));
  } catch (error) {
    console.error('Event quote replacement failed:',error.code || error.type || error.name);
    return res.status(502).json({error:I18n.t('Impossible de vérifier le paiement précédent. Le devis actuel est conservé.')});
  } finally {
    operation();
  }
});
app.post('/api/admin/event-requests/:id/resend-quote',adminOnly,async(req,res)=>{
  const db=readDB(), request=paymentTarget(db,'event',req.params.id);
  if(!request || !canManageEventQuote(db,req.session,request))return res.sendStatus(404);
  if(!request.quoteSnapshot || !eventQuoteTokenIsValid(request) || !request.paymentLinkUrl || request.quotePaidAt || request.status==='fermée')return res.sendStatus(409);
  if(!crmEmailAllowed(req.session))return res.json({emailStatus:'disabled',revision:request.quoteRevision});
  if(['queued','sending'].includes(request.quoteEmailDelivery?.status))return res.status(409).json({error:I18n.t('Un envoi de devis est déjà en cours.')});
  const release=claimEventQuoteOperation(request.id);
  if(!release)return res.sendStatus(409);
  try {
    const attempt=Math.floor(Date.now()/300000);
    const result=await sendEventQuotePaymentLinkEmail(request,'-resend-'+attempt);
    mutateDB(latest=>{
      const row=paymentTarget(latest,'event',request.id);
      if(!row || row.paymentTokenHash!==request.paymentTokenHash || row.quoteResendAttempt===attempt)return false;
      if(result.status==='sent')row.quoteResendAttempt=attempt;
      row.quoteEmailDelivery={status:result.status,revision:row.quoteRevision,providerId:result.id||'',error:result.error||'',sentAt:result.status==='sent'?new Date().toISOString():''};
      crmAudit.record(latest,req.session,'event.quote_resent',String(request.id),{revision:request.quoteRevision,result:result.status});
    });
    return res.json({emailStatus:result.status,revision:request.quoteRevision});
  } catch { return res.sendStatus(502); }
  finally { release(); }
});
app.post('/api/admin/event-requests/:id/refund',adminOnly,(req,res)=>refundPayment('event',req,res));
app.delete('/api/admin/event-requests/:id', adminOnly, (req, res) => {
  const db=readDB(), request=paymentTarget(db,'event',req.params.id);
  if (request?.quotePaidAt || request?.quotePaymentSetup || request?.paymentReference) return res.status(409).json({error:I18n.t('Une demande avec un historique de paiement doit être conservée.')});
  db.eventRequests=(db.eventRequests||[]).filter(item=>item !== request);
  writeDB(db);
  res.json({success:true});
});

// Bundles CRUD
app.post('/api/admin/bundles', adminOnly, (req, res) => {
  const db=readDB(); if(!db.bundles) db.bundles=[];
  const {name,description,price,originalPrice,image,kitIds,tag}=req.body;
  if(!name||!price) return res.status(400).json({error:I18n.t('Nom et prix requis')});
  const bundle={id:db.bundles.length>0?Math.max(...db.bundles.map(b=>b.id))+1:1,name,description:description||'',price:parseFloat(price),originalPrice:parseFloat(originalPrice)||0,image:image||'',kitIds:kitIds||[],tag:tag||'',createdAt:new Date().toISOString()};
  db.bundles.push(bundle); writeDB(db);
  res.json({success:true,bundle});
});
app.put('/api/admin/bundles/:id', adminOnly, (req, res) => {
  const db=readDB(); const idx=(db.bundles||[]).findIndex(b=>b.id===parseInt(req.params.id));
  if(idx===-1) return res.status(404).json({error:I18n.t('Non trouvé')});
  db.bundles[idx]={...db.bundles[idx],...req.body,id:db.bundles[idx].id,price:parseFloat(req.body.price)||db.bundles[idx].price};
  writeDB(db); res.json({success:true,bundle:db.bundles[idx]});
});
app.delete('/api/admin/bundles/:id', adminOnly, (req, res) => { const db=readDB(); db.bundles=(db.bundles||[]).filter(b=>b.id!==parseInt(req.params.id)); writeDB(db); res.json({success:true}); });



// ========== ADMIN PRO HELPERS: analytics, discounts, inventory ==========
function isFiniteNumber(v) { return Number.isFinite(Number(v)); }
function money(n) { return Number((Number(n) || 0).toFixed(2)); }
function parseIdList(raw) {
  if (Array.isArray(raw)) return raw.map(v => parseInt(v)).filter(Number.isFinite);
  return String(raw || '').split(',').map(v => parseInt(v.trim())).filter(Number.isFinite);
}
function parseStringList(raw) {
  if (Array.isArray(raw)) return raw.map(v => String(v).trim()).filter(Boolean);
  return String(raw || '').split(',').map(v => v.trim()).filter(Boolean);
}
function normalizeProductImages(raw, fallback = '') {
  const values = Array.isArray(raw) ? raw : String(raw || '').split(/\r?\n/);
  const cleaned = values.map(value => String(value || '').trim().slice(0, 1000)).filter(value => {
    if (!value || /^javascript:/i.test(value)) return false;
    return /^(https?:\/\/|\/|[a-z0-9_.-]+\/|[a-z0-9_.-]+$)/i.test(value);
  });
  const fallbackValue = String(fallback || '').trim();
  if (!cleaned.length && fallbackValue && !/^javascript:/i.test(fallbackValue)) cleaned.push(fallbackValue.slice(0, 1000));
  return [...new Set(cleaned)].slice(0, 10);
}
function normalizeProductIncludes(raw) {
  const values = Array.isArray(raw) ? raw : String(raw || '').split(/\r?\n/);
  return values.map(value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 120)).filter(Boolean).slice(0, 24);
}
function normalizeProductChoices(raw, prefix, existing = []) {
  if (!Array.isArray(raw)) return [];
  const used = new Set();
  return raw.slice(0, 16).map((choice, index) => {
    if (typeof choice === 'string') choice={label:choice};
    const label = String(choice?.label || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!label) return null;
    let id = String(choice?.id || `${prefix}-${index + 1}`).replace(/[^a-z0-9_-]/gi, '-').slice(0, 64) || `${prefix}-${index + 1}`;
    while (used.has(id)) id = `${id}-${index + 1}`;
    used.add(id);
    const previous = existing?.find(option=>String(option?.id)===id);
    return {
      id,
      label,
      ...(choice.active === false || (choice.active === undefined && previous?.active === false) ? {active:false} : {}),
      translations:normalizeTranslations(choice.translations,previous?.translations),
      description: String(choice?.description || '').replace(/\s+/g, ' ').trim().slice(0, 180),
      priceDelta: money(Math.max(0, Math.min(10000, Number(choice?.priceDelta) || 0)))
    };
  }).filter(Boolean);
}
function getStockQty(kit) {
  return kit.stockQty != null && kit.stockQty !== '' && isFiniteNumber(kit.stockQty) ? Number(kit.stockQty) : null;
}
function isKitAvailable(kit) {
  const stock = getStockQty(kit);
  return kit.visible !== false && kit.active !== false && kit.enabled !== false && !kit.deletedAt && !kit.archivedAt && kit.inStock !== false && (stock === null || stock > 0);
}
function invalidProduct(message) { throw Object.assign(new Error(message),{productValidation:true}); }

function validateIncludedItems(rows) {
  if (!Array.isArray(rows) || rows.length>40) invalidProduct(I18n.t('Utilisez au maximum 40 éléments inclus bilingues.'));
  const seen=new Set();
  return rows.map(row=>{
    const {id,fr,en}=row || {};
    if (typeof id!=='string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) || seen.has(id)) invalidProduct(I18n.t('Chaque élément inclus doit avoir un identifiant unique et valide.'));
    seen.add(id);
    if ([fr,en].some(label=>typeof label!=='string' || !label.trim() || label.trim().length>240)) invalidProduct(I18n.t('Remplissez les deux langues de chaque élément inclus, avec au plus 240 caractères par langue.'));
    if ([fr,en].some(productStorefront.optionalEasel)) invalidProduct(I18n.t('Un chevalet en option doit être ajouté aux accessoires, pas au contenu du kit.'));
    return {id,fr:fr.trim(),en:en.trim()};
  });
}

function normalizeKitContents(body,existing,payload) {
  const legacyError=()=>invalidProduct(I18n.t('Le contenu bilingue existant est protégé. Utilisez les éléments bilingues de l’éditeur pour le modifier.'));
  const suppliedEnglish=body.translations?.en?.includes;
  if (existing.id != null) {
    if (body.includes !== undefined && JSON.stringify(body.includes)!==JSON.stringify(existing.includes)) legacyError();
    if (suppliedEnglish !== undefined && JSON.stringify(suppliedEnglish)!==JSON.stringify(existing.translations?.en?.includes)) legacyError();
  }
  if (existing.includes !== undefined) payload.includes=existing.includes;
  else if (body.includes !== undefined && existing.id == null) payload.includes=body.includes;
  const english=existing.translations?.en?.includes ?? (existing.id==null?suppliedEnglish:undefined);
  if (english !== undefined) (payload.translations.en ||= {}).includes=english;
  delete payload.includedItems;
  delete payload.confirmIncludedChanges;
  if (body.includedItems === undefined) return;
  const rows=validateIncludedItems(body.includedItems);
  const reviewed=productStorefront.reviewIncludes(existing);
  const prior=productStorefront.inclusions(existing);
  const removed=prior.some(item=>!rows.some(row=>row.id===item.id));
  if ((removed || (!Array.isArray(existing.includedItems) && reviewed.unresolved.length)) && body.confirmIncludedChanges!==true) {
    invalidProduct(I18n.t('Vérifiez le contenu d’origine et confirmez les changements avant de remplacer ou retirer des éléments.'));
  }
  payload.includedItems=rows;
}

function normalizeProductFacts(input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) invalidProduct(I18n.t('Informations produit invalides.'));
  const facts={};
  if (input.type) {
    if (!['trace','pretraced'].includes(input.type)) invalidProduct(I18n.t('Informations produit invalides.'));
    facts.type=input.type;
  }
  if (input.difficulty) {
    if (!['beginner','intermediate','advanced'].includes(input.difficulty)) invalidProduct(I18n.t('Informations produit invalides.'));
    facts.difficulty=input.difficulty;
  }
  if (input.minutes) {
    const minutes=Number(input.minutes);
    if (!Number.isInteger(minutes) || minutes<1 || minutes>1440) invalidProduct(I18n.t('Entrez une durée valide en minutes.'));
    facts.minutes=minutes;
  }
  if (input.tutorialLanguages?.length) {
    if (!Array.isArray(input.tutorialLanguages) || input.tutorialLanguages.some(lang=>!['fr','en'].includes(lang))) invalidProduct(I18n.t('Informations produit invalides.'));
    facts.tutorialLanguages=[...new Set(input.tutorialLanguages)];
  }
  if (input.supplies?.fr || input.supplies?.en) {
    const {fr,en}=input.supplies;
    if ([fr,en].some(label=>typeof label!=='string' || !label.trim() || label.trim().length>300)) invalidProduct(I18n.t('Indiquez le matériel à prévoir dans les deux langues.'));
    facts.supplies={fr:fr.trim(),en:en.trim()};
  }
  return facts;
}
function normalizeKitPayload(body, existing = {}) {
  const payload = { ...body, translations:normalizeTranslations(body.translations,existing.translations) };
  delete payload.tags;
  delete payload.badges;
  payload.price = parseFloat(body.price ?? existing.price) || 0;
  payload.compareAtPrice = parseFloat(body.compareAtPrice ?? body.originalPrice ?? existing.compareAtPrice) || 0;
  payload.categoryId = body.categoryId ? parseInt(body.categoryId) : (existing.categoryId || null);
  payload.featured = body.featured === undefined ? !!existing.featured : (body.featured === true || body.featured === 'true');
  payload.shortDesc = body.shortDesc ?? existing.shortDesc ?? '';
  payload.description = body.description ?? existing.description ?? '';
  payload.images = normalizeProductImages(body.images ?? existing.images, body.image || existing.image || '');
  payload.image = payload.images[0] || '';
  normalizeKitContents(body,existing,payload);
  payload.sizeOptions = body.sizeOptions === undefined ? existing.sizeOptions || [] : normalizeProductChoices(body.sizeOptions, 'size',existing.sizeOptions);
  payload.addOns = body.addOns === undefined ? existing.addOns || [] : normalizeProductChoices(body.addOns, 'addon',existing.addOns);
  const defaultSizeId = String(body.defaultSizeId ?? existing.defaultSizeId ?? '');
  if (defaultSizeId && !productStorefront.variants(payload).some(option=>option.id===defaultSizeId) && body.defaultSizeId !== undefined) {
    invalidProduct(I18n.t('Choisissez un format par défaut disponible.'));
  }
  payload.defaultSizeId = productStorefront.variants(payload).some(option=>option.id===defaultSizeId) ? defaultSizeId : '';
  if (body.productFacts !== undefined) payload.productFacts=normalizeProductFacts(body.productFacts);
  const stockValue = body.stockQty === undefined ? existing.stockQty : body.stockQty;
  payload.stockQty = stockValue == null || stockValue === '' || !isFiniteNumber(stockValue) ? null : Math.max(0,parseInt(stockValue));
  payload.lowStockThreshold = isFiniteNumber(body.lowStockThreshold) ? Math.max(0, parseInt(body.lowStockThreshold)) : (isFiniteNumber(existing.lowStockThreshold) ? Math.max(0, parseInt(existing.lowStockThreshold)) : 3);
  payload.trackInventory = body.trackInventory === undefined ? (existing.trackInventory !== false) : (body.trackInventory === true || body.trackInventory === 'true');
  const manualStock = body.inStock === undefined ? (existing.inStock !== false) : (body.inStock === true || body.inStock === 'true');
  payload.inStock = manualStock && (payload.stockQty === null || payload.stockQty > 0);
  return payload;
}
function normalizeDiscountPayload(body, existing = {}) {
  const type = String(body.type ?? existing.type ?? 'percent').trim().toLowerCase();
  const codeRaw = String(body.code ?? existing.code ?? '').trim().toUpperCase();
  const requestedMode = String(body.mode ?? existing.mode ?? (codeRaw ? 'code' : 'automatic')).trim().toLowerCase();
  const mode = requestedMode === 'code' ? 'code' : 'automatic';
  return {
    translations:normalizeTranslations(body.translations,existing.translations),
    title: String(body.title ?? body.name ?? existing.title ?? '').trim(),
    mode,
    code: mode === 'code' ? codeRaw : '',
    type,
    value: parseFloat(body.value ?? existing.value ?? 0) || 0,
    scope: String(body.scope ?? existing.scope ?? 'all').trim(),
    kitIds: parseIdList(body.kitIds ?? existing.kitIds),
    categoryIds: parseIdList(body.categoryIds ?? existing.categoryIds),
    tags: [],
    minQty: Math.max(1, parseInt(body.minQty ?? existing.minQty ?? 1) || 1),
    buyQty: Math.max(1, parseInt(body.buyQty ?? existing.buyQty ?? 2) || 2),
    freeQty: Math.max(1, parseInt(body.freeQty ?? existing.freeQty ?? 1) || 1),
    active: body.active === undefined ? (existing.active !== false) : (body.active === true || body.active === 'true'),
    startsAt: String(body.startsAt ?? existing.startsAt ?? '').trim(),
    endsAt: String(body.endsAt ?? existing.endsAt ?? '').trim(),
    customerLabel: String(body.customerLabel ?? existing.customerLabel ?? '').trim(),
    stackable: false
  };
}
function discountMode(discount) {
  const explicit = String(discount?.mode || '').trim().toLowerCase();
  if (explicit === 'code' || explicit === 'automatic') return explicit;
  return String(discount?.code || '').trim() ? 'code' : 'automatic';
}
function validateDiscountDefinition(discount, db, excludeId = null) {
  if (!discount.title) return I18n.t('Nom du rabais requis');
  if (!['percent','fixed','bogo'].includes(discount.type)) return I18n.t('Type de rabais invalide');
  if (!['all','kits','categories'].includes(discount.scope)) return I18n.t('Portée du rabais invalide');
  if (discount.type === 'percent' && (!(discount.value > 0) || discount.value > 100)) return I18n.t('Le pourcentage doit être entre 0 et 100');
  if (discount.type === 'fixed' && !(discount.value > 0)) return I18n.t('Le montant du rabais doit être supérieur à 0');
  if (discount.scope === 'kits' && !(discount.kitIds || []).length) return I18n.t('Sélectionnez au moins un produit');
  if (discount.scope === 'categories' && !(discount.categoryIds || []).length) return I18n.t('Sélectionnez au moins une catégorie');
  if (discount.mode === 'code') {
    if (!discount.code) return I18n.t('Code promo requis');
    const duplicate = (db.discounts || []).some(item => String(item.id) !== String(excludeId ?? '') && String(item.code || '').trim().toUpperCase() === discount.code);
    if (duplicate) return I18n.t('Ce code promo est déjà utilisé');
  }
  if (discount.startsAt && discount.endsAt && discount.startsAt > discount.endsAt) return I18n.t('La date de fin doit être après la date de début');
  return '';
}
function isDiscountActive(discount, now = new Date()) {
  if (!discount || discount.active === false) return false;
  if (discount.startsAt && new Date(discount.startsAt) > now) return false;
  if (discount.endsAt && new Date(discount.endsAt + 'T23:59:59') < now) return false;
  return true;
}
function getActiveDiscounts(db) {
  return (db.discounts || []).filter(d => isDiscountActive(d));
}
function discountAppliesToKit(discount, kit) {
  const scope = discount.scope || 'all';
  if (scope === 'all') return true;
  if (scope === 'kits') return (discount.kitIds || []).map(Number).includes(Number(kit.id));
  if (scope === 'categories') {
    const kitCategories = [kit.categoryId, ...(Array.isArray(kit.categoryIds) ? kit.categoryIds : [])].filter(value => value !== undefined && value !== null).map(Number);
    return (discount.categoryIds || []).map(Number).some(id => kitCategories.includes(id));
  }
  return true;
}
function getBestSingleKitDiscount(db, kit) {
  const price = Number(kit.price) || 0;
  let best = null;
  for (const d of getActiveDiscounts(db)) {
    if (discountMode(d) !== 'automatic') continue;
    if ((Number(d.minQty) || 1) > 1) continue;
    if (!discountAppliesToKit(d, kit)) continue;
    if (d.type === 'bogo') {
      if (!best) best = { amount: 0, discount: d, label: I18n.field(d,'customerLabel') || I18n.msg`Achetez ${d.buyQty || 1}, obtenez ${d.freeQty || 1} gratuit` };
      continue;
    }
    let amount = 0;
    if (d.type === 'percent') amount = price * Math.min(100, Math.max(0, Number(d.value) || 0)) / 100;
    if (d.type === 'fixed') amount = Math.min(price, Math.max(0, Number(d.value) || 0));
    if (amount > (best?.amount || 0)) best = { amount, discount: d, label: I18n.field(d,'customerLabel') || I18n.field(d,'title') || I18n.t('Rabais') };
  }
  return best;
}
function enrichPublicKit(kit, db) {
  const stockQty = getStockQty(kit);
  const lowStockThreshold = isFiniteNumber(kit.lowStockThreshold) ? Number(kit.lowStockThreshold) : 3;
  const available = isKitAvailable(kit);
  const best = getBestSingleKitDiscount(db, kit);
  const salePrice = best && best.amount > 0 ? money((Number(kit.price) || 0) - best.amount) : null;
  return {
    ...kit,
    stockQty,
    lowStockThreshold,
    inStock: available,
    isLowStock: available && stockQty !== null && stockQty > 0 && stockQty <= lowStockThreshold,
    stockLabel: !available ? I18n.t('Épuisé') : I18n.t('En stock'),
    salePrice,
    effectivePrice: salePrice ?? (Number(kit.price) || 0),
    originalPrice: Number(kit.price) || 0,
    discountLabel: best?.label || '',
    hasDiscount: !!(best && (best.amount > 0 || best.discount?.type === 'bogo'))
  };
}
function getPublicKits(db) {
  const config = marketingCore.normalizeMarketingConfig(db.marketingConfig);
  return (db.kits || []).filter(kit => kit.visible !== false).map(k => {
    const enriched = enrichPublicKit(productOptions.resolveKit(db,k), db);
    const { copyRequestKey, stockQty, lowStockThreshold, trackInventory, optionTemplateId, optionTemplateName, optionOverrides, ...publicKit } = enriched;
    publicKit.includedItems=productStorefront.inclusions(k);
    const publicPath = marketingCore.pathFor('product', marketingCore.entitySlug(config, 'product', k));
    return { ...suppressLegacyPlayback(withCatalogCopy(publicKit), db), publicPath };
  });
}
function pricingDiscountContext(db, promoCode = '') {
  const code = String(promoCode || '').trim().toUpperCase();
  const active = getActiveDiscounts(db);
  const automatic = active.filter(discount => discountMode(discount) === 'automatic');
  const matchingCodes = code ? active.filter(discount => discountMode(discount) === 'code' && String(discount.code || '').trim().toUpperCase() === code) : [];
  return {
    code,
    promoCodeValid: !code || matchingCodes.length > 0,
    codeDiscountIds: new Set(matchingCodes.map(discount => String(discount.id))),
    discounts: [...automatic, ...matchingCodes]
  };
}
function buildPromotionCandidate(discount, db, items = []) {
  const eligible = [];
  items.forEach((item, index) => {
    if (item.type !== 'kit') return;
    const kit = (db.kits || []).find(record => Number(record.id) === Number(item.kitId)) || item;
    if (!discountAppliesToKit(discount, kit)) return;
    const qty = Math.max(1, Number(item.qty) || 1);
    const unitPrice = Math.max(0, Number(item.unitPrice) || Number(item.price) || 0);
    const discountUnitPrice = Math.max(0, Number(item.discountBaseUnitPrice ?? unitPrice) || 0);
    eligible.push({ index, item, qty, unitPrice, discountUnitPrice });
  });
  const eligibleQty = eligible.reduce((sum, entry) => sum + entry.qty, 0);
  if (!eligible.length || eligibleQty < Math.max(1, Number(discount.minQty) || 1)) return { discount, total:0, allocations:new Map(), eligibleQty };
  const allocations = new Map();
  if (discount.type === 'percent') {
    const rate = Math.min(100, Math.max(0, Number(discount.value) || 0)) / 100;
    for (const entry of eligible) allocations.set(entry.index, money(entry.discountUnitPrice * entry.qty * rate));
  } else if (discount.type === 'fixed') {
    const amountEach = Math.max(0, Number(discount.value) || 0);
    for (const entry of eligible) allocations.set(entry.index, money(Math.min(entry.discountUnitPrice, amountEach) * entry.qty));
  } else if (discount.type === 'bogo') {
    const buy = Math.max(1, parseInt(discount.buyQty) || 1);
    const free = Math.max(1, parseInt(discount.freeQty) || 1);
    let freeUnits = Math.floor(eligibleQty / (buy + free)) * free;
    for (const entry of eligible.slice().sort((a,b) => a.discountUnitPrice - b.discountUnitPrice)) {
      if (freeUnits <= 0) break;
      const units = Math.min(entry.qty, freeUnits);
      if (units > 0) allocations.set(entry.index, money(units * entry.discountUnitPrice));
      freeUnits -= units;
    }
  }
  const total = money([...allocations.values()].reduce((sum, amount) => sum + Number(amount || 0), 0));
  return { discount, total, allocations, eligibleQty };
}
function priceOrder(db, items = [], promoCode = '', address = {}) {
  const context = pricingDiscountContext(db, promoCode);
  const baseLines = items.map(item => {
    const lineSubtotal = money((Number(item.unitPrice) || Number(item.price) || 0) * (Number(item.qty) || 1));
    return { item, lineSubtotal };
  });
  const candidates = context.discounts.map(discount => buildPromotionCandidate(discount, db, items)).filter(candidate => candidate.total > 0);
  let subtotal = money(baseLines.reduce((sum, line) => sum + line.lineSubtotal, 0));
  let discountTotal = 0;
  let promoDiscountTotal = 0;
  const discountsApplied = [];
  const pricedItems = baseLines.map((line, index) => {
    let best = { amount:0, candidate:null };
    for (const candidate of candidates) {
      const amount = Math.max(0, Number(candidate.allocations.get(index)) || 0);
      if (amount > best.amount) best = { amount, candidate };
    }
    const itemDiscount = money(Math.min(line.lineSubtotal, best.amount));
    discountTotal += itemDiscount;
    if (best.candidate && itemDiscount > 0) {
      const discount = best.candidate.discount;
      const isCode = context.codeDiscountIds.has(String(discount.id));
      if (isCode) promoDiscountTotal += itemDiscount;
      discountsApplied.push({
        id:discount.id,
        title:discount.title,
        type:discount.type,
        mode:discountMode(discount),
        code:isCode ? context.code : '',
        amount:itemDiscount,
        itemId:line.item.id
      });
    }
    const discount = best.candidate?.discount || null;
    return {
      ...line.item,
      originalUnitPrice:Number(line.item.unitPrice) || 0,
      discountAmount:itemDiscount,
      discountLabel:I18n.field(discount,'customerLabel') || I18n.field(discount,'title') || '',
      lineSubtotal:line.lineSubtotal,
      lineTotal:money(line.lineSubtotal - itemDiscount)
    };
  });
  discountTotal = money(discountTotal);
  promoDiscountTotal = money(promoDiscountTotal);
  const codeCandidates = candidates.filter(candidate => context.codeDiscountIds.has(String(candidate.discount.id)));
  const promoCodeQualified = !context.code || codeCandidates.some(candidate => candidate.total > 0);
  const promoCodeApplied = !context.code || promoDiscountTotal > 0 || (promoCodeQualified && codeCandidates.some(candidate => candidate.total > 0));
  const commerce = commerceCore.calculateCommerceTotals(db.commerceConfig, pricedItems, subtotal, discountTotal, address);
  return { items:pricedItems, subtotal, discountTotal, discountsApplied, promoCode:context.code, promoCodeValid:context.promoCodeValid, promoCodeQualified, promoCodeApplied, promoDiscountTotal, ...commerce, total:commerce.total };
}
function findKit(db, kitId) { return (db.kits || []).find(k => Number(k.id) === Number(kitId)); }
function updateKitStock(kit, delta, db, orderId, reason) {
  const stock = getStockQty(kit);
  if (stock === null) return null;
  const before = stock;
  const after = Math.max(0, before + delta);
  kit.stockQty = after;
  kit.inStock = after > 0;
  kit.updatedAt = new Date().toISOString();
  db.inventoryMovements = db.inventoryMovements || [];
  db.inventoryMovements.push({ id: Date.now() + Math.floor(Math.random()*1000), orderId, kitId: kit.id, kitName: kit.name, type: delta < 0 ? 'sale' : 'restock', quantity: delta, before, after, reason, createdAt: new Date().toISOString() });
  return { before, after };
}

function inventoryNeeds(items) {
  const needs = new Map();
  const add = (kitId, qty) => {
    if (kitId) needs.set(Number(kitId), (needs.get(Number(kitId)) || 0) + qty);
  };
  for (const item of items) {
    const qty = Number(item.qty) || 1;
    if (item.type === 'kit') add(item.kitId || Number(item.id), qty);
    if (item.type === 'bundle') for (const kitId of item.kitIds || []) add(kitId, qty);
    if (['custom-bundle','custom-event-package'].includes(item.type)) {
      for (const part of item.customData?.items || []) add(part.kitId, Number(part.qty) * qty);
    }
  }
  return needs;
}

function validateInventory(db, items) {
  const tracked = [];
  for (const [kitId, qty] of inventoryNeeds(items)) {
    const kit = findKit(db, kitId);
    if (!kit || !isKitAvailable(kit)) return { error: I18n.t('Un produit du panier n’est plus disponible') };
    const stock = getStockQty(kit);
    if (stock === null) continue;
    if (qty > stock) return { error: I18n.msg`Inventaire insuffisant pour ${kit.name}. Reste: ${stock}` };
    tracked.push({ kitId, qty });
  }
  return { tracked };
}

function reserveInventoryForItems(db, items, orderId) {
  const result = validateInventory(db, items);
  if (result.error) return result;
  for (const { kitId, qty } of result.tracked) {
    updateKitStock(findKit(db, kitId), -qty, db, orderId, I18n.t('Commande / forfait client'));
  }
  return result;
}

function recoverOrderReservations(db, order) {
  // Stripe sandbox orders intentionally do not hold stock or seats.
  if (order.paymentProvider === 'stripe' && order.paymentEnvironment === 'test') return {};
  const held = new Map((!order.inventoryRestocked ? reservedOrderInventory(db,order) : [])
    .map(({kitId,qty}) => [Number(kitId),qty]));
  const stockToReserve = [];
  for (const [kitId,qty] of inventoryNeeds(order.items || [])) {
    const missing = qty - (held.get(kitId) || 0);
    if (missing <= 0) continue;
    const kit = findKit(db,kitId);
    const stock = kit ? getStockQty(kit) : null;
    if (!kit || !isKitAvailable(kit) || (stock !== null && stock < missing)) {
      return {error:I18n.t('Inventaire insuffisant pour rétablir cette commande.')};
    }
    if (stock !== null) stockToReserve.push({kitId,qty:missing,kit});
  }
  const tickets = eventTicketItems(order);
  const needsSeats = tickets.length && (!order.eventSeatsReserved || order.eventSeatsReleased);
  if (needsSeats) {
    const seats = reserveEventSeatsForItems(db,tickets);
    if (seats.error) return seats;
    order.eventSeatsReserved = true;
    order.eventSeatsReleased = false;
  }
  // Seat validation precedes every physical debit and all writes are synchronous.
  if (stockToReserve.length || order.inventoryRestocked || (held.size && !order.inventoryReserved)) {
    for (const {kitId,qty,kit} of stockToReserve) {
      updateKitStock(kit,-qty,db,order.id,I18n.t('Commande / forfait client'));
      held.set(kitId,(held.get(kitId) || 0) + qty);
    }
    order.inventoryReserved = held.size > 0;
    order.inventoryRestocked = false;
    order.inventoryReservation = {tracked:[...held].map(([kitId,qty])=>({kitId,qty})),recoveredAt:new Date().toISOString(),releasedAt:''};
  }
  return {};
}

function legacyInventoryDebits(db) {
  const byOrder = new Map();
  for (const move of db.inventoryMovements || []) {
    if (move.orderId == null || !['sale','restock'].includes(move.type)) continue;
    const quantity = Number(move.before) - Number(move.after);
    if (!Number.isSafeInteger(quantity) || (move.type === 'sale' ? quantity <= 0 : quantity >= 0)) continue;
    const orderId = String(move.orderId), kitId = Number(move.kitId);
    if (!byOrder.has(orderId)) byOrder.set(orderId,new Map());
    const byKit = byOrder.get(orderId);
    byKit.set(kitId,(byKit.get(kitId) || 0) + quantity);
  }
  return byOrder;
}

function reservedOrderInventory(db, order, legacyDebits) {
  if (Array.isArray(order.inventoryReservation?.tracked)) return order.inventoryReservation.tracked;
  // The legacy flag was set even for orders whose kits did not track stock.
  const debits = (legacyDebits ?? legacyInventoryDebits(db)).get(String(order.id));
  if (!debits) return [];
  return [...inventoryNeeds(order.items || [])].flatMap(([kitId, ordered]) => {
    const qty = Math.min(ordered,debits.get(kitId) || 0);
    return qty > 0 ? [{kitId,qty}] : [];
  });
}

function releaseOrderInventory(db, order, reason) {
  if (!order.inventoryReserved || order.inventoryRestocked) return false;
  const quantities = reservedOrderInventory(db,order);
  if (!quantities.length) return false;
  for (const {kitId,qty} of quantities) {
    const kit = findKit(db,kitId);
    if (kit) updateKitStock(kit,qty,db,order.id,reason);
  }
  order.inventoryRestocked = true;
  if (order.inventoryReservation) order.inventoryReservation.releasedAt = new Date().toISOString();
  return true;
}

function checkoutPaymentAmountError(total) {
  if (!validPrice(total)) return I18n.t('Prix invalide');
  if (isStripeEnabled() && total > 0 && total < 0.5) return I18n.t('Le montant minimum pour Stripe est de 0,50 CAD.');
  return '';
}
function isStripeEnabled() {
  return String(process.env.PAYMENT_PROVIDER || '').toLowerCase() === 'stripe' && Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PUBLISHABLE_KEY);
}
function stripeEnvironment() {
  const secret = String(process.env.STRIPE_SECRET_KEY || '');
  const publishable = String(process.env.STRIPE_PUBLISHABLE_KEY || '');
  if (secret.startsWith('sk_live_') || publishable.startsWith('pk_live_')) return 'live';
  if (secret.startsWith('sk_test_') || publishable.startsWith('pk_test_')) return 'test';
  return String(process.env.STRIPE_MODE || 'test').trim().toLowerCase() === 'live' ? 'live' : 'test';
}
function isTicketPaymentEnabled() {
  return isStripeEnabled() && Boolean(String(process.env.STRIPE_WEBHOOK_SECRET || '').trim());
}
function stripeAmountCents(amount) {
  return stripeState.cents(amount);
}
function encodeStripeForm(params) {
  const body = new URLSearchParams();
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') body.append(key, String(value));
  });
  return body.toString();
}
function stripeRequest(method, endpoint, params = {}, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const secret = process.env.STRIPE_SECRET_KEY;
    if (!secret) return reject(new Error(I18n.t('STRIPE_SECRET_KEY manquant')));
    const body = method === 'GET' ? '' : encodeStripeForm(params);
    const req = https.request({
      hostname: 'api.stripe.com',
      path: endpoint,
      method,
      headers: {
        Authorization: 'Basic ' + Buffer.from(secret + ':').toString('base64'),
        'Stripe-Version': '2024-06-20',
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }),
        ...extraHeaders
      }
    }, resp => {
      let data = '';
      resp.on('data', chunk => data += chunk);
      resp.on('end', () => {
        let parsed = {};
        try { parsed = data ? JSON.parse(data) : {}; } catch { parsed = { raw: data }; }
        if (resp.statusCode >= 400) return reject(Object.assign(new Error(parsed.error?.message || `Stripe error ${resp.statusCode}`),{statusCode:resp.statusCode,stripeError:parsed.error?.type,stripeCode:parsed.error?.code}));
        resolve(parsed);
      });
    });
    req.on('error', reject);
    req.setTimeout?.(12000, () => req.destroy(new Error('Stripe request timed out')));
    if (body) req.write(body);
    req.end();
  });
}
async function createStripePaymentIntentForOrder(order) {
  return withLocale(order.locale, () => stripeRequest('POST', '/v1/payment_intents', {
    amount: stripeAmountCents(order.total),
    currency: 'cad',
    'automatic_payment_methods[enabled]': 'true',
    description: I18n.msg`Commande Arty ${order.id}`,
    'metadata[orderId]': order.id,
    'metadata[customerEmail]': order.customer?.email || order.guestEmail || '',
    'metadata[source]': 'arty-creation'
  }, { 'Idempotency-Key':'arty-order-' + order.id }));
}
async function retrieveStripePaymentIntent(paymentIntentId) {
  return stripeRequest('GET', `/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`);
}

function isExpiredCheckoutHold(db, order, now = Date.now(), legacyDebits) {
  if (!order || stripeState.confirmedPayment(order)) return false;
  if (order.status === 'annulée' && order.paymentProvider === 'stripe' && order.stripe?.status !== 'canceled' && (order.paymentReference || order.paymentSetup)) return true;
  if (seatHolds.isExpiredEventSeatHold(order, now)) return true;
  if (!order.inventoryReserved || order.inventoryRestocked) return false;
  if (!reservedOrderInventory(db,order,legacyDebits).length) return false;
  const expires = order.inventoryReservation ? Date.parse(order.inventoryReservation.expiresAt) : Date.parse(order.createdAt) + inventoryHoldDuration;
  return Number.isFinite(expires) && now >= expires;
}

let eventHoldSweepPromise = null;
let lastEventHoldSweepAt = 0;
let eventHoldSweepOffset = 0;
const missingPaymentCooldowns=new Map();
const checkoutRetryKey=order=>String(order.id)+':'+String(order.paymentReference||'');
function deferMissingPayment(order,error,now=Date.now()){
  if(!order.paymentReference||!(error.statusCode===404||error.stripeCode==='resource_missing'))return false;
  missingPaymentCooldowns.set(checkoutRetryKey(order),now+15*60*1000);
  if(missingPaymentCooldowns.size>1000)missingPaymentCooldowns.delete(missingPaymentCooldowns.keys().next().value);
  return true;
}
async function reconcileExpiredEventSeatHolds({ force = false } = {}) {
  if (eventHoldSweepPromise) return eventHoldSweepPromise;
  if (!force && Date.now() - lastEventHoldSweepAt < 15000) return;
  lastEventHoldSweepAt = Date.now();
  eventHoldSweepPromise = (async () => {
    const snapshot = readDB(), now = Date.now(), legacyDebits = legacyInventoryDebits(snapshot);
    for(const [key,until] of missingPaymentCooldowns)if(until<=now)missingPaymentCooldowns.delete(key);
    const outstanding = (snapshot.orders || []).filter(order => isExpiredCheckoutHold(snapshot,order,now,legacyDebits)&&
      (force||!missingPaymentCooldowns.has(checkoutRetryKey(order))));
    const start = outstanding.length ? eventHoldSweepOffset % outstanding.length : 0;
    const expired = outstanding.slice(start).concat(outstanding.slice(0, start)).slice(0, 30);
    eventHoldSweepOffset = outstanding.length ? (start + expired.length) % outstanding.length : 0;
    for (const candidate of expired) {
      try {
        if (!candidate.paymentReference && !candidate.paymentSetup) {
          mutateDB(db => {
            const order = db.orders.find(item => item.id === candidate.id);
            if (!isExpiredCheckoutHold(db,order) || order.paymentReference || order.paymentSetup) return false;
            setCheckoutCancelled(db,order,'reservation_expired','system:checkout-hold');
          });
          continue;
        }
        if (candidate.paymentProvider !== 'stripe') continue;
        let intent;
        if (candidate.paymentReference) intent = await retrieveStripePaymentIntent(candidate.paymentReference);
        else if (stripeState.canRetryOperation(candidate.paymentSetup.createdAt)) intent = await createStripePaymentIntentForOrder(candidate);
        else {
          mutateDB(db => {
            const order = db.orders.find(item => item.id === candidate.id);
            if (!isExpiredCheckoutHold(db,order) || order.paymentReference || order.paymentResolution?.required) return false;
            order.paymentResolution = {required:true,reason:'payment_setup_uncertain',at:new Date().toISOString()};
          });
          continue;
        }
        if (!orderMatchesIntent(candidate,intent)) continue;
        if (['requires_payment_method','requires_confirmation','requires_action'].includes(intent.status)) {
          intent = await stripeRequest('POST','/v1/payment_intents/' + encodeURIComponent(intent.id) + '/cancel',{cancellation_reason:'abandoned'});
        }
        const order = mutateDB(db => {
          const current = db.orders.find(item => item.id === candidate.id);
          if (!current || !orderMatchesIntent(current,intent) || (intent.status !== 'succeeded' && !isExpiredCheckoutHold(db,current))) return false;
          return syncOrderFromStripePaymentIntent(db,intent,'ticket-hold-expiry');
        });
        if (stripeState.canFulfill(order)) await deliverPaidOrderCommunications(order.id,'checkout-hold-recovery');
      } catch (error) {
        if(deferMissingPayment(candidate,error)){
          // Inspect the same snapshot as the expiry sweep. Never infer cancellation from a 404.
          const stockHeld=Boolean(candidate.inventoryReserved && !candidate.inventoryRestocked &&
            reservedOrderInventory(snapshot,candidate,legacyDebits).length);
          const seatsHeld=Boolean(candidate.eventSeatsReserved && !candidate.eventSeatsReleased);
          console.warn('[checkout-hold] Missing Stripe reference; automatic retry deferred for 15 minutes. Order',candidate.id,
            JSON.stringify({cancelled:candidate.status==='annulée',stockHeld,seatsHeld,reviewRequired:Boolean(candidate.paymentResolution?.required)}));
        }
        else console.warn('[checkout-hold] Reconciliation failed for order', candidate.id, error.code||error.name);
      }
    }
  })();
  try { await eventHoldSweepPromise; }
  finally { eventHoldSweepPromise = null; }
}
// Run continuously in the server entry points, even without visitors.
function startCheckoutReconciliation() {
  let running=false;
  const run = async () => {
    if(running)return;
    running=true;
    try {
      reconcileExpiredEventSeatHolds().catch(error => console.error('[checkout-hold] Sweep error',error.code||error.name));
      const {pending,followups}=(()=>{
        const db=readDB();
        return {pending:Object.entries(db.stripeEvents||{}).filter(([,event])=>event.state==='pending'&&!(Date.now()-Date.parse(event.lastAttemptAt||event.committedAt)<30000)).slice(0,20),
          followups:db.orders.filter(item=>item.paymentFollowUpPending&&stripeState.canFulfill(item)).slice(0,20).map(item=>item.id)};
      })();
      for (const [id,event] of pending) {
        try{await completeStripeEvent(id,event);}catch(error){console.warn('[stripe] Follow-up pending:',id,error.code||error.name);}
      }
      for (const id of followups) await deliverPaidOrderCommunications(id);
    }finally{running=false;}
  };
  const safelyRun = () => run().catch(error => console.warn('[stripe] Follow-up failed:',error.code||error.name));
  setInterval(safelyRun,30000).unref();
  setTimeout(safelyRun,1500).unref();
}
function stripeRefundAmountCents(amount){return Math.max(1,Math.round((Number(amount)||0)*100))}
function stripeRefundReason(value){
  const text=String(value||'').toLowerCase();
  if(text.includes('duplicate')||text.includes('double'))return'duplicate';
  if(text.includes('fraud'))return'fraudulent';
  return'requested_by_customer';
}
async function createStripeRefund(paymentIntentId,amount,localRefundId,orderId,reason){
  return stripeRequest('POST','/v1/refunds',{
    payment_intent:paymentIntentId,
    amount:stripeRefundAmountCents(amount),
    reason:stripeRefundReason(reason),
    'metadata[artyRefundId]':localRefundId,
    'metadata[orderId]':String(orderId||''),
    'metadata[adminReason]':String(reason||'').slice(0,450)
  },{'Idempotency-Key':`arty-refund-${localRefundId}`});
}
async function retrieveStripeRefund(refundId){return stripeRequest('GET',`/v1/refunds/${encodeURIComponent(refundId)}`)}
const refundStatus = refund => String(refund.providerStatus || refund.status || '');
const refundPending = refund => ['pending','requires_action'].includes(refundStatus(refund));
const refundIsCommitted = refund => refundPending(refund) || refundStatus(refund) === 'succeeded';
function recomputeOrderRefundState(db, order) {
  const rows = (db.refunds || []).filter(refund => String(refund.orderId) === String(order.id) && refund.paymentProvider === 'stripe' && refund.stripeRefundId);
  const succeeded = rows.filter(refund => refundStatus(refund) === 'succeeded').reduce((sum, refund) => sum + stripeState.cents(refund.amount), 0);
  const pending = rows.filter(refundPending).reduce((sum, refund) => sum + stripeState.cents(refund.amount), 0);
  order.refundedTotal = succeeded / 100;
  order.refundPendingTotal = pending / 100;
  if (succeeded > 0 && succeeded >= stripeState.cents(order.total)) {
    order.refundStatus = 'refunded';
    order.paymentStatus = 'refunded';
    if (order.status !== 'remboursée') {
      order.statusHistory ||= [];
      order.statusHistory.push({from:order.status || '',to:'remboursée',at:new Date().toISOString(),by:'stripe:refund'});
      order.status = 'remboursée';
    }
    if (order.paymentResolution?.required) order.paymentResolution = {...order.paymentResolution,required:false,resolvedAt:new Date().toISOString(),resolvedBy:'stripe:refund'};
    if (rows.some(refund => refundStatus(refund) === 'succeeded' && refund.restock)) {
      releaseOrderInventory(db,order,I18n.t('Remboursement Stripe'));
    }
    releaseEventSeatsForOrder(db,order);
    cancelOrderTicketBookings(db,order);
  } else if (pending > 0) {
    order.refundStatus = 'refund_pending';
    order.paymentStatus = 'refund_pending';
  } else {
    order.refundStatus = succeeded > 0 ? 'partial_refund' : 'none';
    if (stripeState.confirmedPayment(order)) order.paymentStatus = order.status === 'annulée' ? 'refund_needed' : 'paid';
  }
  order.updatedAt = new Date().toISOString();
  return {refundedTotal:succeeded / 100,pendingTotal:pending / 100,committedTotal:(succeeded + pending) / 100};
}
async function createStripeEventRefund(request,amount,localRefundId,reason){
  return stripeRequest('POST','/v1/refunds',{
    payment_intent:request.paymentReference,
    amount:stripeRefundAmountCents(amount),
    reason:stripeRefundReason(reason),
    'metadata[artyEventRefundId]':localRefundId,
    'metadata[eventRequestId]':String(request.id),
    'metadata[eventRequestReference]':String(request.reference||''),
    'metadata[adminReason]':String(reason||'').slice(0,450)
  },{'Idempotency-Key':`arty-event-refund-${localRefundId}`});
}
function recomputeEventQuoteRefundState(request,actor='system:refund'){
  request.quoteRefunds=Array.isArray(request.quoteRefunds)?request.quoteRefunds:[];
  const succeeded=request.quoteRefunds.filter(refund=>String(refund.providerStatus||refund.status)==='succeeded').reduce((sum,refund)=>sum+Number(refund.amount||0),0);
  const pending=request.quoteRefunds.filter(refund=>['pending','requires_action'].includes(String(refund.providerStatus||refund.status||''))).reduce((sum,refund)=>sum+Number(refund.amount||0),0);
  const paidTotal=money(request.paymentAmountReceived||request.quoteAmount||0);
  const refunded=money(Math.min(paidTotal,succeeded)),pendingTotal=money(Math.min(Math.max(0,paidTotal-refunded),pending));
  const net=money(Math.max(0,paidTotal-refunded));
  request.quoteRefundedTotal=refunded;
  request.quoteRefundPendingTotal=pendingTotal;
  request.quoteNetPaid=net;
  if(pendingTotal>0){
    request.quoteRefundStatus='refund_pending';
    request.quotePaymentStatus='refund_pending';
    request.status=request.status==='remboursée'?'remboursée':'payée';
  }else if(paidTotal>0&&refunded>=paidTotal-0.001){
    request.quoteRefundStatus='refunded';
    request.quotePaymentStatus='refunded';
    if(request.quoteRevision)request.quoteStage='refunded';
    request.status='remboursée';
    request.paymentLinkExpiresAt=new Date().toISOString();
  }else if(refunded>0){
    request.quoteRefundStatus='partial_refund';
    request.quotePaymentStatus='paid';
    request.status='payée';
  }else{
    request.quoteRefundStatus='none';
    if(request.quotePaidAt)request.quotePaymentStatus='paid';
  }
  if(['won','refunded'].includes(request.crm?.status)){
    const crmStatus=request.quoteRefundStatus==='refunded'?'refunded':'won';
    crmCore.updateLead({eventRequests:[request]},'event',request.id,{status:crmStatus,finalValue:net},actor);
  }
  request.updatedAt=new Date().toISOString();
  return{refundedTotal:refunded,pendingTotal,netPaid:net,committedTotal:money(refunded+pendingTotal)};
}
function paymentTarget(db, kind, id) {
  return (kind === 'order' ? db.orders : db.eventRequests)?.find(item => String(item.id) === String(id));
}

function targetRefunds(db, kind, target) {
  if (kind === 'event') return target.quoteRefunds ||= [];
  return (db.refunds ||= []).filter(refund => String(refund.orderId) === String(target.id));
}

function refundKeyUsedElsewhere(db, kind, targetId, key) {
  const usesKey = row => row.clientRequestKey === key || (row.requestKey === key && row.requestKey !== row.fingerprint);
  return (db.refunds || []).some(row => usesKey(row) && (kind !== 'order' || String(row.orderId) !== String(targetId))) ||
    (db.eventRequests || []).some(request => (kind !== 'event' || String(request.id) !== String(targetId)) &&
      (request.quoteRefunds || []).some(usesKey));
}

function addTargetRefund(db, kind, target, refund) {
  if (kind === 'event') (target.quoteRefunds ||= []).push(refund);
  else (db.refunds ||= []).push({ ...refund, orderId:target.id });
}

function applyStripeRefund(db, remote) {
  if (!remote?.id || !remote.payment_intent || remote.currency !== 'cad' || !Number.isSafeInteger(remote.amount) || remote.amount <= 0 ||
    !['pending','requires_action','succeeded','failed','canceled'].includes(remote.status)) return null;
  const order = (db.orders || []).find(item => item.paymentProvider === 'stripe' && item.paymentReference === remote.payment_intent);
  const target = order || (db.eventRequests || []).find(item => item.paymentReference === remote.payment_intent);
  if (!target) return null;
  const kind = order ? 'order' : 'event';
  if (remote.amount > stripeState.cents(order ? order.total : target.quoteAmount)) return null;
  const rows = targetRefunds(db,kind,target);
  const localId = order ? remote.metadata?.artyRefundId : remote.metadata?.artyEventRefundId;
  let refund = rows.find(item => item.stripeRefundId === remote.id || (localId && item.id === localId));
  if (refund && ((refund.stripeRefundId && refund.stripeRefundId !== remote.id) ||
      (refund.paymentReference && refund.paymentReference !== remote.payment_intent) ||
      stripeState.cents(refund.amount) !== remote.amount)) return null;
  if (refund && ['succeeded','failed','canceled'].includes(refundStatus(refund)) && refundStatus(refund) !== remote.status) return {kind,target,refund};
  if (!refund) {
    addTargetRefund(db,kind,target,{id:'STRIPE-' + remote.id,amount:remote.amount / 100,reason:remote.reason || '',paymentProvider:'stripe',createdAt:new Date().toISOString()});
    refund = targetRefunds(db,kind,target).find(item => item.id === 'STRIPE-' + remote.id);
  }
  const now = new Date().toISOString();
  Object.assign(refund,{stripeRefundId:remote.id,paymentReference:remote.payment_intent,status:remote.status,providerStatus:remote.status,stripeChargeId:remote.charge || '',failureReason:remote.failure_reason || '',lastSyncedAt:now});
  if (remote.status === 'succeeded') refund.completedAt ||= now;
  if (kind === 'order') {
    recomputeOrderRefundState(db,target);
    if (remote.status === 'succeeded') {
      refund.operationsApplied = true;
      refund.operationsAppliedAt ||= now;
    }
  } else recomputeEventQuoteRefundState(target);
  return {kind,target,refund};
}

async function listStripeRefunds(reference) {
  const refunds = [];
  const query = new URLSearchParams({payment_intent:reference,limit:'100'});
  for (;;) {
    const page = await stripeRequest('GET','/v1/refunds?' + query);
    if (!Array.isArray(page.data) || page.data.some(item => item.payment_intent !== reference)) throw new Error('Invalid Stripe refund list');
    refunds.push(...page.data);
    if (!page.has_more) return refunds;
    const cursor = page.data.at(-1)?.id;
    if (!cursor || cursor === query.get('starting_after')) throw new Error('Invalid Stripe refund cursor');
    query.set('starting_after',cursor);
  }
}

function hasRefundPermission(session, kind) {
  // Public event coordinators never obtain private-event financial privileges.
  // Refunds are owner-only in both workspaces, including rollback mode.
  return session?.role==='admin';
}

function refundableTarget(target, kind) {
  return target?.paymentReference && (kind === 'order' ? target.paymentProvider === 'stripe' && stripeState.confirmedPayment(target) : target.quotePaidAt);
}

const activeRefunds = new Map();
function executeRefund(kind, target, refund) {
  if (activeRefunds.has(refund.id)) return activeRefunds.get(refund.id);
  const promise = (async () => {
    if (!stripeState.canRetryOperation(refund.createdAt)) {
      throw Object.assign(new Error('Expired refund replay window'),{code:'REFUND_REVIEW_REQUIRED'});
    }
    const remote = kind === 'order' ?
      await createStripeRefund(refund.paymentReference,refund.amount,refund.id,target.id,refund.reason) :
      await createStripeEventRefund({...target,paymentReference:refund.paymentReference},refund.amount,refund.id,refund.reason);
    const outcome = mutateDB(db => applyStripeRefund(db,remote) || false);
    if (!outcome || outcome.refund.id !== refund.id) throw new Error('Stripe refund response did not match the stored operation');
    return outcome;
  })().catch(error => {
    if (error.statusCode === 400 && error.stripeError === 'invalid_request_error') {
      mutateDB(db => {
        const current = paymentTarget(db,kind,target.id);
        const saved = current && targetRefunds(db,kind,current).find(item => item.id === refund.id);
        if (!saved || refundStatus(saved) !== 'creating') return false;
        saved.status = saved.providerStatus = 'failed';
        saved.failureReason = String(error.message).slice(0,450);
        saved.lastSyncedAt = new Date().toISOString();
      });
    }
    throw error;
  }).finally(() => activeRefunds.delete(refund.id));
  activeRefunds.set(refund.id,promise);
  return promise;
}

async function refundPayment(kind, req, res) {
  const translateError = (status,message,operationStatus) => res.status(status).json({error:I18n.t(message),operationStatus});
  if (!hasRefundPermission(req.session,kind)) return translateError(403,'Permission insuffisante');
  const target = paymentTarget(readDB(),kind,req.params.id);
  if (!target) return translateError(404,'Demande non trouvée');
  if (!refundableTarget(target,kind)) return translateError(409,'Aucun paiement Stripe confirmé n’a été encaissé pour cette commande. Aucun remboursement n’est nécessaire.');
  if (!isStripeEnabled()) return translateError(503,'Stripe n’est pas configuré');
  if(req.session.audience==='crm'&&!crmCommerce.refundAccess(req.session,target,kind))
    return translateError(403,'Les remboursements CRM ne sont pas autorisés dans cet environnement.');
  const requested = req.body.amount == null || req.body.amount === '' ? null : stripeState.cents(req.body.amount);
  if (requested !== null && (!validPrice(req.body.amount) || !Number.isSafeInteger(requested) || requested <= 0)) return translateError(400,'Montant de remboursement invalide','rejected');
  const reason = String(req.body.reason || I18n.t('Demande client')).trim().slice(0,450);
  const fingerprint = hashToken(JSON.stringify([requested,reason,Boolean(req.body.restock)]));
  const clientKey = req.get('Idempotency-Key');
  if (clientKey !== undefined && (!clientKey || clientKey.length > 200)) return translateError(400,'Identifiant de remboursement invalide.','rejected');
  const requestKey = clientKey || fingerprint;
  try {
    const [intent, remoteRefunds] = await Promise.all([retrieveStripePaymentIntent(target.paymentReference), listStripeRefunds(target.paymentReference)]);
    const session = getSession(req);
    if (!hasRefundPermission(session,kind)) return translateError(session ? 403 : 401,'Permission insuffisante');
    const db = readDB(), current = paymentTarget(db,kind,req.params.id);
    if(session.audience==='crm'&&(!current||!crmCommerce.refundAccess(session,current,kind)))
      return translateError(403,'Les remboursements CRM ne sont pas autorisés dans cet environnement.');
    if (!refundableTarget(current,kind) || current.paymentReference !== target.paymentReference || intent.status !== 'succeeded' ||
      !(kind === 'order' ? orderMatchesIntent(current,intent) : eventMatchesIntent(current,intent))) return translateError(409,'Stripe ne confirme aucun paiement réussi pour cette commande.');
    for (const remote of remoteRefunds) if (!applyStripeRefund(db,remote)) return translateError(502,'Impossible de vérifier le remboursement Stripe.');
    const rejectOperation = (status,message) => {
      if (remoteRefunds.length) writeDB(db);
      return translateError(status,message,'rejected');
    };
    const rows = targetRefunds(db,kind,current);
    const matching = rows.find(item => item.requestKey === requestKey);
    if ((matching && matching.fingerprint !== fingerprint) || (clientKey && refundKeyUsedElsewhere(db,kind,current.id,clientKey))) {
      return rejectOperation(409,'Cette opération de remboursement correspond à une autre demande.');
    }
    const unresolved = rows.find(item => refundStatus(item) === 'creating');
    if (!matching && unresolved && (clientKey || unresolved.fingerprint !== fingerprint)) {
      return rejectOperation(409,'Une autre opération Stripe doit être vérifiée avant de créer un remboursement.');
    }
    let refund = matching || unresolved;
    const replayed = Boolean(refund);
    if (!refund) {
      if (rows.some(refundPending)) return rejectOperation(409,'Un remboursement Stripe est déjà en cours. Attendez sa confirmation avant d’en créer un autre.');
      const committed = rows.filter(item => item.stripeRefundId && refundIsCommitted(item)).reduce((sum,item) => sum + stripeState.cents(item.amount), 0);
      const remaining = intent.amount_received - committed;
      const amount = requested ?? remaining;
      if (amount <= 0 || amount > remaining) return rejectOperation(400,'Montant de remboursement invalide');
      refund = {id:(kind === 'order' ? 'RF-' : 'ERF-') + crypto.randomUUID(),amount:amount / 100,reason,requestKey,clientRequestKey:clientKey,fingerprint,
        status:'creating',providerStatus:'creating',paymentReference:current.paymentReference,paymentProvider:'stripe',
        restock:kind === 'order' && amount === remaining && Boolean(req.body.restock),createdAt:new Date().toISOString(),by:session.email};
      addTargetRefund(db,kind,current,refund);
    }
    writeDB(db);
    let outcome = {kind,target:current,refund};
    if (refundStatus(refund) === 'creating') outcome = await executeRefund(kind,current,refund);
    const updatedSession = getSession(req);
    if (!hasRefundPermission(updatedSession,kind)) return translateError(updatedSession ? 403 : 401,'Permission insuffisante');
    const saved = outcome.refund;
    if (['failed','canceled'].includes(refundStatus(saved))) return res.status(502).json({error:I18n.t('Stripe n’a pas pu compléter le remboursement.'),refund:saved,stripeStatus:refundStatus(saved),operationStatus:'failed',replayed});
    if (kind === 'order') return res.json({success:true,refund:saved,order:outcome.target,stripeStatus:refundStatus(saved),replayed,restockApplied:!!saved.restock && !!outcome.target.inventoryRestocked});
    const emailStatus = refundStatus(saved) === 'succeeded' ? (await deliverEventQuoteRefundEmail(current.id,saved.id)).status : 'not_needed';
    const latest = paymentTarget(readDB(),kind,current.id);
    res.json({success:true,refund:saved,request:latest,savedRequest:latest,stripeStatus:refundStatus(saved),replayed,emailStatus});
  } catch (error) {
    console.error('Stripe refund reconciliation failed:',error.message);
    if (error.code === 'REFUND_REVIEW_REQUIRED') return translateError(409,'Résultat Stripe incertain. Vérifiez cette opération dans Stripe avant de poursuivre.');
    const failed = error.statusCode === 400 && error.stripeError === 'invalid_request_error';
    translateError(502,failed ? 'Stripe n’a pas pu compléter le remboursement.' : 'Résultat Stripe incertain. Réessayez la même opération de remboursement.',failed ? 'failed' : 'uncertain');
  }
}

async function syncPendingEventRefunds(request) {
  let changed = false;
  for (const refund of request.quoteRefunds || []) {
    if (!refund.stripeRefundId || !refundPending(refund)) continue;
    try {
      const remote = await retrieveStripeRefund(refund.stripeRefundId);
      const outcome = mutateDB(db => applyStripeRefund(db,remote) || false);
      if (!outcome) continue;
      changed = true;
      if (refundStatus(outcome.refund) === 'succeeded') await deliverEventQuoteRefundEmail(request.id,refund.id);
    } catch (error) { console.warn('Stripe event refund reconciliation failed:',error.message); }
  }
  return changed;
}
function orderMatchesIntent(order, intent) {
  return isMatchingQuoteIntent(order,intent) && stripeState.validIntent(intent, {
    reference:order.paymentReference, amount:order.total, ownerKey:'orderId', ownerId:order.id,
    mode:order.paymentEnvironment, allowUnlinked:Boolean(order.paymentSetup || order.crmCheckoutExpires)
  });
}

function setCheckoutCancelled(db, order, reason, by) {
  const previous = order.status;
  orderCancellation.recordCancellation(order, reason, {by});
  order.paymentStatus = 'cancelled';
  order.status = 'annulée';
  if (previous !== order.status) {
    order.statusHistory ||= [];
    order.statusHistory.push({from:previous || '',to:order.status,at:order.cancellation.at,by,cancellationReason:order.cancellation.reason});
  }
  releaseOrderInventory(db, order, I18n.t('Paiement annulé'));
  releaseEventSeatsForOrder(db, order);
  cancelOrderTicketBookings(db, order);
}

function reconcileLatePayment(db, order) {
  const reason = orderCancellation.cancellationDetails(order)?.reason;
  const expired = ['reservation_expired','stripe_cancelled','payment_setup_failed'].includes(reason);
  const reserved = expired && (order.inventoryRestocked || order.eventSeatsReleased) && !recoverOrderReservations(db,order).error;
  order.paymentResolution = { required:true, reason:expired ? (reserved ? 'reservation_recovered' : 'reservation_unavailable') : 'order_cancelled', at:new Date().toISOString() };
}

function markOrderPaid(db, order, intent, source) {
  if (order.paymentCapturedAt) return;
  const now = new Date().toISOString();
  const previous = order.status;
  order.paymentCapturedAt = now;
  order.paidAt ||= now;
  order.stripe = { ...order.stripe, status:'succeeded', amountReceived:intent.amount_received / 100, confirmedAt:now, source };
  if (['refund_pending','refunded'].includes(order.paymentStatus) || previous === 'remboursée') return;
  if (previous === 'annulée' || order.inventoryRestocked || order.eventSeatsReleased) {
    order.paymentStatus = 'refund_needed';
    reconcileLatePayment(db, order);
    return;
  }
  order.paymentStatus = 'paid';
  order.paymentFollowUpPending = true;
  if (!previous || previous === 'en attente de paiement') {
    order.status = 'payée';
    order.statusHistory ||= [];
    order.statusHistory.push({from:previous || '',to:order.status,at:now,by:'stripe:' + source});
  }
}

function syncOrderFromStripePaymentIntent(db, intent, source = 'stripe', eventCreated = 0) {
  if (!intent?.id) return null;
  const order = (db.orders || []).find(item => item.paymentReference === intent.id) ||
    (db.orders || []).find(item => !item.paymentReference && String(item.id) === String(intent.metadata?.orderId));
  if (!order || !orderMatchesIntent(order,intent)) return null;
  order.paymentProvider = 'stripe';
  order.paymentReference = intent.id;
  if (typeof intent.livemode === 'boolean') {
    order.paymentEnvironment = intent.livemode ? 'live' : 'test';
    order.isTest = !intent.livemode;
  }
  if (intent.status === 'succeeded') {
    order.stripe = { ...order.stripe, paymentIntentId:intent.id };
    markOrderPaid(db, order, intent, source);
    if (stripeState.canFulfill(order)) ensurePaidOrderBookings(db, order);
  } else if (!stripeState.confirmedPayment(order) && (!eventCreated || eventCreated >= (order.stripe?.lastEventCreated || 0)) &&
    (order.stripe?.status !== 'canceled' || intent.status === 'canceled')) {
    order.stripe = { ...order.stripe, paymentIntentId:intent.id, status:intent.status, lastEventCreated:eventCreated || order.stripe?.lastEventCreated || 0 };
    if (intent.status === 'canceled') {
      setCheckoutCancelled(db, order, source === 'ticket-hold-expiry' ? 'reservation_expired' : 'stripe_cancelled', 'stripe:' + source);
    } else if (order.status !== 'annulée') {
      order.paymentStatus = intent.status === 'processing' || intent.status === 'requires_capture' ? 'processing' : intent.last_payment_error ? 'failed' : 'pending';
    }
  }
  order.updatedAt = new Date().toISOString();
  return order;
}


function verifyStripeSignature(rawBody, signatureHeader, secret) {
  if (typeof signatureHeader !== 'string' || !secret || !Buffer.isBuffer(rawBody)) return false;
  const parts = signatureHeader.split(',').map(part => part.trim().split('='));
  const timestamp = parts.find(([name]) => name === 't')?.[1];
  if (!/^\d+$/.test(timestamp || '') || Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
  const expected = crypto.createHmac('sha256',secret).update(timestamp + '.').update(rawBody).digest();
  return parts.some(([name,value]) => name === 'v1' && /^[a-f0-9]{64}$/i.test(value || '') &&
    crypto.timingSafeEqual(expected,Buffer.from(value,'hex')));
}

function recordStripeEvent(db, event) {
  db.stripeEvents ||= {};
  const orderSource = 'webhook:' + event.type;
  let work = {};
  const object = event.data?.object || {};
  if (event.type.startsWith('payment_intent.')) {
    const order = syncOrderFromStripePaymentIntent(db,object,orderSource,event.created);
    const request = syncEventRequestFromStripePaymentIntent(db,object,orderSource,event.created);
    if (object.status === 'succeeded') {
      if (stripeState.canFulfill(order)) work.orderId = order.id;
      if (request?.quotePaymentStatus === 'paid' && !request.paymentResolution?.required) work.eventId = request.id;
    }
    work.matched = Boolean(order || request);
  } else if (event.type === 'checkout.session.expired') {
    work.matched = crmQuotePayments.expire(db, object);
  } else if (['refund.created','refund.updated','refund.failed','charge.refund.updated'].includes(event.type)) {
    const outcome = applyStripeRefund(db,object);
    work.matched = Boolean(outcome);
    if (outcome?.kind === 'event' && refundStatus(outcome.refund) === 'succeeded') {
      work.eventRefund = {requestId:outcome.target.id,refundId:outcome.refund.id};
    }
  }
  const now = new Date().toISOString();
  const pending = work.orderId || work.eventId || work.eventRefund;
  const result = {type:event.type,state:pending ? 'pending' : 'complete',committedAt:now,completedAt:pending ? '' : now,...work};
  db.stripeEvents[event.id] = result;
  return result;
}

const processingStripeEvents = new Map();
function completeStripeEvent(id, work) {
  if (!work || work.state === 'complete') return Promise.resolve();
  if (processingStripeEvents.has(id)) return processingStripeEvents.get(id);
  const promise = (async () => {
    const statuses = [];
    if (work.orderId) {
      const email = await deliverPaidOrderCommunications(work.orderId);
      statuses.push(email.confirmationStatus,email.ticketStatus,email.adminStatus);
    }
    if (work.eventId) {
      const request = paymentTarget(readDB(),'event',work.eventId);
      if (request?.quotePaymentStatus === 'paid' && !request.paymentResolution?.required) {
        const calendar = await syncEventRequestCalendar(work.eventId);
        const email = await deliverEventQuotePaidEmail(work.eventId);
        statuses.push(calendar.action,email.status);
      }
    }
    if (work.eventRefund) statuses.push((await deliverEventQuoteRefundEmail(work.eventRefund.requestId,work.eventRefund.refundId)).status);
    const retry = statuses.some(status => ['failed','error','sending'].includes(status));
    mutateDB(db => {
      const current = db.stripeEvents?.[id];
      if (!current || current.state === 'complete') return false;
      current.effects = statuses;
      current.lastAttemptAt = new Date().toISOString();
      if (!retry) {
        current.state = 'complete';
        current.completedAt = current.lastAttemptAt;
      }
    });
    if (retry) throw new Error('Payment follow-up needs retry');
  })().finally(() => processingStripeEvents.delete(id));
  processingStripeEvents.set(id,promise);
  return promise;
}
async function handleStripeWebhook(req, res) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET || '';
  if (!secret) return res.status(503).send('Stripe webhook is not configured');
  if (!verifyStripeSignature(req.body,req.headers['stripe-signature'],secret)) return res.status(400).send('Webhook signature verification failed');
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); }
  catch { return res.sendStatus(400); }
  if (!/^evt_[a-z0-9_-]{1,150}$/i.test(event?.id || '') || typeof event.type !== 'string') return res.sendStatus(400);
  try {
    const existing = readDB().stripeEvents?.[event.id];
    const work = existing || mutateDB(db => recordStripeEvent(db,event));
    await completeStripeEvent(event.id,work);
    res.json({received:true});
  } catch (error) {
    console.error('Stripe webhook reconciliation failed:', error.message);
    res.status(503).send('Webhook reconciliation will be retried');
  }
}
function computeAdminAnalytics(db) {
  const allOrders = db.orders || [];
  const orders = allOrders.filter(order => !order.isTest);
  const testOrders = allOrders.filter(order => !!order.isTest);
  const orderById = new Map(allOrders.map(order => [String(order.id), order]));
  const refunds = (db.refunds || []).filter(refund => !orderById.get(String(refund.orderId))?.isTest);
  const now = new Date();
  const monthKey = now.toISOString().slice(0,7);
  const realOrders = orders.filter(order => order.status !== 'annulée');
  const paidOrders = realOrders.filter(order => order.paymentStatus === 'paid' && order.status !== 'remboursée');
  const onlineRevenue = money(paidOrders.reduce((sum,order)=>sum+Number(order.total||0),0));
  const manual = salesReporting.manualSalesSummary(db);
  const manualSales = manual.sales;
  const manualRevenue = manual.revenue;
  const revenue = money(onlineRevenue + manualRevenue);
  const paidRevenue = revenue;
  // A two-person Interac booking is one financial transaction and two seats.
  const salesCount = paidOrders.length + manual.transactions;
  const monthManualSales = manualSales.filter(sale => sale.paidAt.slice(0,7) === monthKey);
  const monthOrders = paidOrders.filter(order => String(order.paidAt || order.createdAt || '').slice(0,7) === monthKey);
  const todayKey = now.toISOString().slice(0,10);
  const todayOrders = paidOrders.filter(order => String(order.paidAt || order.createdAt || '').slice(0,10) === todayKey);
  const todayManualSales = manualSales.filter(sale => sale.paidAt.slice(0,10) === todayKey);
  const statusCounts = orders.reduce((acc,order)=>{const key=order.status||'nouvelle';acc[key]=(acc[key]||0)+1;return acc;},{});
  const daily = [];
  for (let i=13;i>=0;i--) {
    const day = new Date(now); day.setDate(now.getDate()-i);
    const key = day.toISOString().slice(0,10);
    const dayOrders = paidOrders.filter(order => String(order.paidAt || order.createdAt || '').slice(0,10) === key);
    const dayManual = manualSales.filter(sale => sale.paidAt.slice(0,10) === key);
    daily.push({ date:key.slice(5), revenue:money(dayOrders.reduce((sum,order)=>sum+Number(order.total||0),0)+dayManual.reduce((sum,sale)=>sum+sale.amount,0)), orders:dayOrders.length+dayManual.length });
  }
  const productMap = {};
  for (const order of paidOrders) for (const item of (order.items||[])) {
    const name = item.name || I18n.t('Produit');
    if (!productMap[name]) productMap[name] = { name, qty:0, revenue:0 };
    productMap[name].qty += Number(item.qty)||0;
    productMap[name].revenue += Number(item.lineTotal ?? (Number(item.price||0)*Number(item.qty||0))) || 0;
  }
  for (const sale of manualSales) {
    const name = sale.eventTitle + ' (Interac)';
    if (!productMap[name]) productMap[name] = { name, qty:0, revenue:0 };
    productMap[name].qty += sale.admissions;
    productMap[name].revenue += sale.amount;
  }
  const topProducts = Object.values(productMap).sort((a,b)=>b.revenue-a.revenue).slice(0,8).map(item=>({ ...item, revenue:money(item.revenue) }));
  const lowInventory = (db.kits||[]).map(kit=>enrichPublicKit(kit,db)).filter(kit=>kit.isLowStock || !kit.inStock).sort((a,b)=>Number(a.stockQty??999)-Number(b.stockQty??999)).slice(0,20);
  const refundTotal = money(refunds.reduce((sum,refund)=>sum+Number(refund.amount||0),0));
  return {
    revenue,
    paidRevenue,
    onlineRevenue,
    manualRevenue,
    manualTransactions:manual.transactions,
    manualAdmissions:manual.admissions,
    salesCount,
    pendingRevenue:money(orders.filter(order=>order.paymentStatus==='pending').reduce((sum,order)=>sum+Number(order.total||0),0)),
    monthRevenue:money(monthOrders.reduce((sum,order)=>sum+Number(order.total||0),0)+monthManualSales.reduce((sum,sale)=>sum+sale.amount,0)),
    todayRevenue:money(todayOrders.reduce((sum,order)=>sum+Number(order.total||0),0)+todayManualSales.reduce((sum,sale)=>sum+sale.amount,0)),
    ordersCount:orders.length,
    testOrdersCount:testOrders.length,
    paidOrdersCount:paidOrders.length,
    monthOrdersCount:monthOrders.length,
    todayOrdersCount:todayOrders.length,
    monthSalesCount:monthOrders.length+monthManualSales.length,
    todaySalesCount:todayOrders.length+todayManualSales.length,
    averageOrder:salesCount ? money(revenue / salesCount) : 0,
    discountTotal:money(paidOrders.reduce((sum,order)=>sum+Number(order.discountTotal||0),0)),
    refundTotal,
    statusCounts,
    dailySales:daily,
    topProducts,
    lowInventory,
    lowInventoryCount:lowInventory.length,
    activeDiscounts:(db.discounts||[]).filter(discount=>isDiscountActive(discount)).length,
    newEventRequests:(db.eventRequests||[]).filter(request=>(request.status||'nouvelle')==='nouvelle').length,
    bookingsCount:(db.bookings||[]).filter(booking=>!booking.isTest).length,
    latestOrders:orders.slice().sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).slice(0,6)
  };
}

// ========== CLIENT-CREATED BUNDLE DEAL RULES ==========
function defaultBundleDealRules() {
  return [
    { id: 101, label: 'Rabais groupe 10+', appliesTo: 'all', minQty: 10, percent: 10, customTextFee: 12, active: true, createdAt: new Date().toISOString() },
    { id: 102, label: 'Rabais événement 20+', appliesTo: 'event', minQty: 20, percent: 15, customTextFee: 0, active: true, createdAt: new Date().toISOString() },
    { id: 103, label: 'Rabais mariage 30+', appliesTo: 'wedding', minQty: 30, percent: 18, customTextFee: 0, active: true, createdAt: new Date().toISOString() }
  ];
}
function getBundleDealRules(db) {
  if (!Array.isArray(db.bundleDealRules) || !db.bundleDealRules.length) return defaultBundleDealRules();
  return db.bundleDealRules;
}
app.get('/api/bundle-deals', (req, res) => {
  const db = readDB();
  res.json(getBundleDealRules(db).filter(r => r.active !== false).sort((a,b)=>(Number(a.minQty)||0)-(Number(b.minQty)||0)));
});
app.get('/api/admin/bundle-deals', adminOnly, (req, res) => {
  const db = readDB();
  res.json(getBundleDealRules(db).sort((a,b)=>(Number(a.minQty)||0)-(Number(b.minQty)||0)));
});
app.post('/api/admin/bundle-deals', adminOnly, (req, res) => {
  const db = readDB();
  const body = req.body || {};
  const rule = {
    id: Date.now(),
    label: String(body.label || '').trim(),
    translations:normalizeTranslations(body.translations),
    appliesTo: ['all','group','event','wedding'].includes(body.appliesTo) ? body.appliesTo : 'all',
    minQty: Math.max(1, parseInt(body.minQty) || 1),
    percent: Math.max(0, Math.min(90, Number(body.percent) || 0)),
    customTextFee: Math.max(0, Number(body.customTextFee) || 0),
    active: body.active !== false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  if (!rule.label) return res.status(400).json({ error: I18n.t('Nom de règle requis') });
  db.bundleDealRules = Array.isArray(db.bundleDealRules) && db.bundleDealRules.length ? db.bundleDealRules : defaultBundleDealRules();
  db.bundleDealRules.push(rule);
  writeDB(db);
  res.json({ success: true, rule });
});
app.put('/api/admin/bundle-deals/:id', adminOnly, (req, res) => {
  const db = readDB();
  db.bundleDealRules = Array.isArray(db.bundleDealRules) && db.bundleDealRules.length ? db.bundleDealRules : defaultBundleDealRules();
  const i = db.bundleDealRules.findIndex(r => String(r.id) === String(req.params.id));
  if (i === -1) return res.status(404).json({ error: I18n.t('Règle non trouvée') });
  const body = req.body || {};
  db.bundleDealRules[i] = {
    ...db.bundleDealRules[i],
    translations:normalizeTranslations(body.translations,db.bundleDealRules[i].translations),
    label: String(body.label ?? db.bundleDealRules[i].label).trim(),
    appliesTo: ['all','group','event','wedding'].includes(body.appliesTo) ? body.appliesTo : db.bundleDealRules[i].appliesTo,
    minQty: Math.max(1, parseInt(body.minQty) || db.bundleDealRules[i].minQty || 1),
    percent: Math.max(0, Math.min(90, Number(body.percent ?? db.bundleDealRules[i].percent) || 0)),
    customTextFee: Math.max(0, Number(body.customTextFee ?? db.bundleDealRules[i].customTextFee) || 0),
    active: body.active !== false,
    updatedAt: new Date().toISOString()
  };
  writeDB(db);
  res.json({ success: true, rule: db.bundleDealRules[i] });
});
app.delete('/api/admin/bundle-deals/:id', adminOnly, (req, res) => {
  const db = readDB();
  db.bundleDealRules = (Array.isArray(db.bundleDealRules) && db.bundleDealRules.length ? db.bundleDealRules : defaultBundleDealRules()).filter(r => String(r.id) !== String(req.params.id));
  writeDB(db);
  res.json({ success: true });
});

// Override inventory reservation so client-created bundles/events also reduce stock.
const { createStore: createPostEventStore, createPostEventReviews, configFromEnv: postEventConfig } = require('./post-event-reviews');
const postEventReviews = createPostEventReviews({
  store: createPostEventStore(`${DB_PATH}.post-event-reviews.json`),
  readDb: () => normalizeDB(safeReadJSON(DB_PATH)),
  bookingBelongsToEvent,
  config: postEventConfig(process.env, {
    publicUrl: normalizePublicUrl(), contact: businessEmailAddress('events'),
    storageSafe: storageHealth.ok, mailConfigured: transactionalEmailIsConfigured()
  }),
  deliver: message => sendTransactionalEmail({ ...message, replyTo: departmentMail.routingEnabled()?'info':'events',sender:'marketing' }),
  pace: () => new Promise(resolve => setTimeout(resolve, 600))
});
require('./post-event-routes').install({
  app, service: postEventReviews, fullAdminOnly, previewSite: '',
  recordOptOut(email) {
    const db = readDB();
    crmCore.updateCustomerPreferences(db, email, { marketingConsent: false, marketingConsentSource: 'post-event-unsubscribe' }, email);
    writeDB(db);
  }
});

legalRoutes.install(app,{readDB,writeDB,fullAdminOnly,optionalAuth,baseURL:normalizePublicUrl,legacyPublicPolicy,
  rateLimit:createRateLimiter({windowMs:15*60*1000,max:8,scope:'privacy-request'}),
  supportEmail:()=>businessEmailAddress('support'),
  configuredContact:()=>({email:businessEmailAddress('info'),marketingMailingAddress:marketingSignupDisclosure()?.address||''}),
  sendPrivacyReceipt:(record,locale)=>sendTransactionalEmail({
    to:record.email,replyTo:'support',idempotencyKey:'privacy-receipt-'+record.id,
    subject:legal.t(locale,'Demande de confidentialité reçue','Privacy request received'),
    text:legal.t(locale,'Nous avons reçu votre demande de confidentialité. Conservez cette référence : ',
      'We received your privacy request. Keep this reference: ')+record.id
  })});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
if (require.main === module) {
  app.listen(PORT, () => console.log(`Arty! server → http://localhost:${PORT}`));
  postEventReviews.start();
  startCheckoutReconciliation();
}

// ===== FINAL SERVER-SIDE PACKAGE PRICING OVERRIDE =====
// Do not trust client totals for custom bundles/events. Recalculate from kit prices and bundle deal rules.
function effectiveKitUnitPriceForPackage(db, kit) {
  const base = Number(kit?.price) || 0;
  const best = typeof getBestSingleKitDiscount === 'function' ? getBestSingleKitDiscount(db, kit) : null;
  const amount = best && Number(best.amount) > 0 ? Number(best.amount) : 0;
  return money(Math.max(0, base - amount));
}
function bestBundleDealRuleServer(db, totalQty, purpose) {
  const rules = (typeof getBundleDealRules === 'function' ? getBundleDealRules(db) : (db.bundleDealRules || []))
    .filter(r => r && r.active !== false)
    .sort((a,b)=>(Number(b.minQty)||0)-(Number(a.minQty)||0));
  return rules.find(r => totalQty >= (Number(r.minQty)||1) && ((r.appliesTo||'all') === 'all' || (r.appliesTo||'all') === purpose)) || null;
}
function calculateCustomPackageItem(db, raw, type) {
  const cd = raw.customData && typeof raw.customData === 'object' ? raw.customData : {};
  const purpose = type === 'custom-event-package'
    ? (cd.eventType === 'wedding' ? 'wedding' : 'event')
    : (['group','event','wedding'].includes(cd.purpose) ? cd.purpose : 'group');
  const rawItems = Array.isArray(cd.items) ? cd.items : [];
  const cleanItems = [];
  for (const rawItem of rawItems) {
    const kitId = positiveInteger(rawItem?.kitId);
    const qty = positiveInteger(rawItem?.qty, 1000);
    if (!kitId || !qty) return { error: I18n.t('Article ou quantité invalide') };
    const kit = (db.kits || []).find(k => Number(k.id) === Number(kitId));
    if (!kit) return { error: I18n.msg`Kit non trouvé dans le forfait: ${kitId}` };
    if (!isKitAvailable(kit)) return { error: I18n.msg`${kit.name} est épuisé` };
    if (!validPrice(kit.price)) return { error: I18n.t('Prix invalide') };
    const unitPrice = effectiveKitUnitPriceForPackage(db, kit);
    const canvas = packageCanvas(db,kit);
    cleanItems.push({ kitId: kit.id, name: kit.name, ...canvas,
      translations:kit.translations, qty, unitPrice, lineTotal: money(unitPrice * qty) });
  }
  const totalQty = cleanItems.reduce((s,i)=>s+i.qty,0);
  if (!totalQty) return { error: I18n.t('Sélectionnez au moins un produit pour le forfait') };
  const subtotal = money(cleanItems.reduce((s,i)=>s+i.lineTotal,0));
  const rule = bestBundleDealRuleServer(db, totalQty, purpose);
  const percent = rule ? Math.max(0, Math.min(90, Number(rule.percent)||0)) : 0;
  const discount = money(subtotal * percent / 100);
  const customText = String(cd.customText || '').trim().slice(0, 90);
  const customTextFee = customText ? money(Number(rule?.customTextFee ?? 12) || 0) : 0;
  const total = money(Math.max(0, subtotal - discount + customTextFee));
  const name = type === 'custom-event-package'
    ? I18n.msg`Événement ${String(cd.eventLabel || I18n.t('personnalisé')).trim()} (${totalQty} kits)`
    : I18n.msg`Forfait personnalisé (${totalQty} kits)`;
  return {
    id: String(raw.id || `${type}-${Date.now()}`),
    type,
    name,
    unitPrice: total,
    price: total,
    image: String(raw.image || '').trim(),
    qty: Math.max(1, parseInt(raw.qty) || 1),
    customData: {
      ...cd,
      purpose,
      customText,
      subtotal,
      discount,
      customTextFee,
      discountRule: rule || null,
      serverPriced: true,
      items: cleanItems
    }
  };
}
function packageCanvas(db, kit) {
  const effective = productOptions.resolveKit(db,kit);
  const includedSize = productStorefront.startingVariant(effective);
  const canvasTracing = productStorefront.tracingChoices(effective,includedSize)[0];
  return canvasTracing ? {canvasTracing, sizeLabel:includedSize.label} : {};
}

function buildEventTicketItem(db, raw, qty) {
  const input = raw.customData && typeof raw.customData === 'object' ? raw.customData : {};
  const parsed = ticketPricing.parseItemId(raw.id);
  if (!parsed || (input.eventId != null && Number(input.eventId) !== parsed.eventId)) return { error:'Invalid event ticket selection' };
  const event = (db.events || []).find(item => Number(item.id) === parsed.eventId);
  if (!eventLifecycle.eventCanAcceptBookings(event)) return { error:I18n.t('Cet événement est terminé ou n’est plus disponible à la réservation') };
  const parsedQty = Number(qty);
  if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > 10) return { error:'Select between 1 and 10 tickets' };
  const available = Math.max(0, (parseInt(event.maxSpots) || 0) - (parseInt(event.bookedSpots) || 0));
  if (parsedQty > available) return { error:'Not enough seats remaining for this event' };
  const options = ticketPricing.eventOptions(event);
  const option = options.length ? ticketPricing.optionById(event,parsed.optionId) : null;
  if ((options.length && !option) || (!options.length && parsed.optionId)) return { error:'This ticket type is no longer available. Remove it from your cart and select a current ticket.' };
  if (input.ticketOptionId && String(input.ticketOptionId) !== String(option?.id || '')) return { error:'Ticket type mismatch' };
  const price = option ? option.price : event.price;
  if (!validPrice(price)) return { error: I18n.t('Prix invalide') };
  const unitPrice = money(price);
  const labelFr = option ? option.labelFr + ' — ' : '';
  const labelEn = option ? option.labelEn + ' — ' : '';
  return {
    id:ticketPricing.itemId(event.id,option?.id),
    eventId:event.id,
    type:'event-ticket',
    ticketOptionId:option?.id || '',
    name:'Billet ' + labelFr + event.title,
    translations:{en:{name:'Ticket ' + labelEn + localizeCatalog(event,'en').title}},
    unitPrice,
    price:unitPrice,
    image:String(event.image || '').trim(),
    qty:parsedQty,
    customData:{
      kind:'event-ticket',eventId:event.id,
      ticketOptionId:option?.id || '',
      ticketOptionLabelFr:option?.labelFr || '',
      ticketOptionLabelEn:option?.labelEn || '',
      eventDate:event.date || '',
      eventTime:event.time || '',
      eventLocation:event.location || ''
    }
  };
}
function studioOrderProductConfig(db, productId) {
  const products = Array.isArray(db.studioConfig?.products) ? db.studioConfig.products : DEFAULT_STUDIO_CONFIG.products;
  return products.find(product => String(product?.id || '') === String(productId || '') && product.active !== false) || null;
}
function buildStudioOrderItem(db, raw, qty, legacyType = '') {
  const customData = raw.customData && typeof raw.customData === 'object' ? raw.customData : {};
  const productId = legacyType === 'custom-photo' ? 'canvas' : legacyType === 'custom-bag' ? 'bag' : String(customData.productType || '').trim();
  const product = studioOrderProductConfig(db, productId);
  if (!product) return { error: I18n.t('Ce produit du Studio n’est plus disponible') };
  const sizes = Array.isArray(product.sizes) ? product.sizes : [];
  const sizeId = String(customData.size || '').trim();
  const size = sizes.find(option => option.active !== false && String(option.id) === sizeId) || (!sizeId && sizes.length === 1 && sizes[0].active !== false ? sizes[0] : null);
  if (!size) return { error: I18n.t('Choisissez un format valide pour votre création') };
  const requestedOptions = customData.options ?? [];
  if (!Array.isArray(requestedOptions) || requestedOptions.some(option => !String(option?.id || '').trim())) return {error:I18n.t('Option invalide')};
  const selectedOptionIds = [...new Set(requestedOptions.map(option => String(option?.id || '').trim()).filter(Boolean))];
  const options = Array.isArray(product.options) ? product.options : [];
  const selectedOptions = selectedOptionIds.map(id => options.find(option => String(option?.id || '') === id && option.active !== false));
  if (selectedOptions.some(option => !option)) return { error: I18n.t('Une option choisie pour votre création n’est plus disponible') };
  if (Number(customData.studioVersion) >= 2 && !Array.isArray(customData.elements)) return {error:I18n.t('Création personnalisée invalide')};
  const count = Array.isArray(customData.elements) ? customData.elements.filter(element => element?.type === 'image').length : Array.isArray(customData.placements) ? customData.placements.length : legacyType === 'custom-bag' ? -1 : customData.imageCount ?? 1;
  const imageCount = count === 0 && legacyType !== 'custom-bag' ? 0 : positiveInteger(count, 6);
  if ((!imageCount && count !== 0) || (legacyType === 'custom-bag' && !imageCount) || (customData.imageCount != null && Number(customData.imageCount) !== imageCount)) return { error: I18n.t('Nombre d’images invalide') };
  if (![size.price ?? product.basePrice, product.extraImagePrice ?? 0, ...selectedOptions.map(option => option.priceDelta ?? 0)].every(validPrice)) return { error: I18n.t('Prix invalide') };
  const basePrice = Math.max(0, Number(size.price ?? product.basePrice) || 0);
  const optionTotal = selectedOptions.reduce((sum, option) => sum + Math.max(0, Number(option.priceDelta) || 0), 0);
  const imageTotal = Math.max(0, imageCount - 1) * Math.max(0, Number(product.extraImagePrice) || 0);
  const unitPrice = money(basePrice + optionTotal + imageTotal);
  if (!unitPrice) return { error: I18n.t('Prix invalide pour le produit personnalisé') };
  const name = String(raw.name || product.nameFr || product.nameEn || I18n.t('Création personnalisée')).trim();
  return {
    id: String(raw.id || `custom-studio-${Date.now()}`),
    type: legacyType || 'custom-studio',
    name,
    unitPrice,
    price: unitPrice,
    image: String(raw.image || '').trim(),
    qty,
    customData: {
      ...customData,
      productType: product.id,
      size: size.id,
      sizeLabel: size.labelFr || size.labelEn || size.id,
      options: selectedOptions.map(option => ({id:option.id,label:option.labelFr || option.labelEn || option.id,priceDelta:Math.max(0, Number(option.priceDelta) || 0)})),
      imageCount,
      serverPriced: true
    }
  };
}
function positiveInteger(value, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return 0;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 && number <= maximum ? number : 0;
}
function validPrice(value) {
  return (typeof value === 'number' || (typeof value === 'string' && value.trim())) && Number.isSafeInteger(stripeState.cents(value)) && Number(value) >= 0;
}
function buildOrderItems(db, rawItems = []) {
  const items = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: I18n.t('Article invalide') };
    const rawId = String(raw.id || '').trim();
    const rawType = String(raw.type || '').trim();
    const itemType = /^(event-ticket|client-bundle|event-package|custom-studio|custom-photo|custom-bag|bundle)-/.exec(rawId)?.[1];
    const canonicalType = {'client-bundle':'custom-bundle','event-package':'custom-event-package'}[itemType] || itemType || 'kit';
    if (rawType && rawType !== canonicalType) return {error:I18n.t('Article invalide')};
    const qty = positiveInteger(raw.qty ?? 1, 1000);
    if (!qty) return { error: I18n.t('Article ou quantité invalide') };
    if (!rawId) return { error: I18n.t('Article invalide') };

    if (canonicalType === 'event-ticket') {
      const built = buildEventTicketItem(db, raw, qty);
      if (built.error) return built;
      items.push(built);
      continue;
    }
    if (canonicalType === 'custom-bundle') {
      const built = calculateCustomPackageItem(db, { ...raw, qty }, 'custom-bundle');
      if (built.error) return built;
      items.push(built);
      continue;
    }
    if (canonicalType === 'custom-event-package') {
      const built = calculateCustomPackageItem(db, { ...raw, qty }, 'custom-event-package');
      if (built.error) return built;
      items.push(built);
      continue;
    }
    if (canonicalType === 'custom-studio') {
      const built = buildStudioOrderItem(db, { ...raw, qty }, qty);
      if (built.error) return built;
      items.push(built);
      continue;
    }

    if (['custom-photo','custom-bag'].includes(canonicalType)) {
      const built = buildStudioOrderItem(db, raw, qty, canonicalType);
      if (built.error) return built;
      items.push(built);
      continue;
    }
    if (rawId.startsWith('bundle-')) {
      const bundleId = positiveInteger(rawId.slice('bundle-'.length));
      const bundle = (db.bundles || []).find(b => Number(b.id) === Number(bundleId));
      if (!bundle || bundle.active === false || bundle.enabled === false || bundle.deletedAt || !validPrice(bundle.price) || !Array.isArray(bundle.kitIds) || !bundle.kitIds.length || bundle.kitIds.some(id => !positiveInteger(id))) return { error: I18n.msg`Ensemble non trouvé: ${rawId}` };
      const configurations = bundle.kitIds.map(id => db.kits.find(kit => Number(kit.id) === Number(id))).filter(Boolean)
        .map(kit => ({kitId:kit.id,name:kit.name,qty:1,...packageCanvas(db,kit)})).filter(kit => kit.canvasTracing);
      items.push({ id: rawId, bundleId, type: 'bundle', name: bundle.name, translations:bundle.translations, unitPrice: money(parseFloat(bundle.price) || 0), price: money(parseFloat(bundle.price) || 0), image: bundle.image || '', qty, kitIds: bundle.kitIds || [],
        ...(configurations.length ? {customData:{items:configurations}} : {}) });
      continue;
    }
    const configuredKitId = raw.customData && typeof raw.customData === 'object' ? raw.customData.kitId : null;
    const prefixedKitId = /^kit-(\d+)(?:-[a-z0-9_-]+)?$/i.exec(rawId)?.[1];
    const kitId = positiveInteger(prefixedKitId || rawId);
    if (!kitId || (configuredKitId != null && positiveInteger(configuredKitId) !== kitId)) return { error: I18n.t('Article invalide') };
    const kit = (db.kits || []).find(k => Number(k.id) === Number(kitId));
    if (!kit) return { error: I18n.msg`Kit non trouvé: ${rawId}` };
    if (!isKitAvailable(kit)) return { error: I18n.msg`${kit.name} est épuisé` };
    const stock = getStockQty(kit);
    if (stock !== null && qty > stock) return { error: I18n.msg`Il reste seulement ${stock} ${kit.name}` };
    const configured = resolveProductConfiguration(productOptions.resolveKit(db,kit), raw);
    if (configured.error) return configured;
    if (!validPrice(kit.price)) return { error: I18n.t('Prix invalide') };
    const basePrice = money(kit.price);
    const unitPrice = money(basePrice + configured.extraPrice);
    items.push({
      id: rawId,
      kitId: kit.id,
      type: 'kit',
      categoryId: kit.categoryId,
      name: kit.name,
      translations:kit.translations,
      unitPrice,
      price: unitPrice,
      discountBaseUnitPrice: basePrice,
      image: (Array.isArray(kit.images) && kit.images[0]) || kit.image || '',
      qty,
      customData: configured.customData
    });
  }
  const availability = validateInventory(db, items);
  if (availability.error) return availability;
  const seats = validateEventSeats(db,items);
  return seats.error ? seats : {items};
}

module.exports = { app, startEventQuoteDelivery, eventQuoteDelivery, startPostEventReviews: postEventReviews.start, readDB, writeDB, mutateDB, reconcileExpiredEventSeatHolds, startCheckoutReconciliation, publicTicketRecord, buildTicketEmailHTML, buildOrderConfirmationEmailHTML, sendAccountWelcomeEmail, sendLoginAlertEmail, sendPasswordResetEmail, sendPasswordChangedEmail, sendEventRequestReceiptEmail, sendEventQuotePaymentLinkEmail, sendEventQuotePaidEmail, sendSupportRequestReceiptEmail, sendSupportReplyEmail, sendContactReceiptEmail, deliverOrderStatusEmail };
