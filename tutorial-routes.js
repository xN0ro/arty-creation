'use strict';

const { randomUUID } = require('node:crypto');
const { I18n, catalog } = require('./localization');
const { ensureState, makeIndex, readOption, readTutorial, TutorialError, thumbnail } = require('./tutorial-catalog');
const { createBunnyStream, syncBunnyParts, MAX_UPLOAD_BYTES } = require('./bunny-stream');
const { createUploadService } = require('./bunny-tutorial-uploads');
const { createRateLimiter } = require('./traffic-protection');

const ADMIN = '/api/admin/tutorials';
const missing = () => { throw new TutorialError(404, 'Tutoriel introuvable.'); };
const optionMissing = () => { throw new TutorialError(404, 'Filtre introuvable.'); };
const order = (a, b) => a.position - b.position || a.id.localeCompare(b.id);

function saveRecord(db, item) {
  const index = db.tutorials.findIndex(row => row.id === item.id);
  if (index < 0) db.tutorials.push(item);
  else db.tutorials[index] = item;
}

function installTutorialRoutes(app, { fullAdminOnly, readDB, writeDB, publicIndex, uploadThumbnail }) {
  const bunny = createBunnyStream();
  const uploads = createUploadService(bunny, { readDB, writeDB });
  const bunnyReads = createRateLimiter({ max: 100, scope: 'tutorial-bunny' });
  const bunnyWrites = createRateLimiter({ windowMs: 10 * 60_000, max: 20, scope: 'tutorial-bunny-sign' });
  app.get('/api/tutorials', (req, res) => {
    res.set('Cache-Control', 'no-cache').json(publicIndex().browse(req.query, req.locale));
  });
  app.get('/api/tutorials/:id', (req, res) => {
    const item = publicIndex().publicDetail(req.params.id, req.locale);
    res.set('Cache-Control', 'no-cache');
    return item ? res.json(item) : res.status(404).json({ error: I18n.t('Tutoriel introuvable.') });
  });

  function currentAdmin(req,res) {
    let allowed = false;
    fullAdminOnly(req,res,() => { allowed = true; });
    return allowed;
  }

  function admin(method, path, action, middleware = []) {
    app[method](ADMIN + path, (_req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      next();
    }, fullAdminOnly, ...middleware, async (req, res, next) => {
      try {
        const db = ensureState(readDB());
        await action(req, res, db);
      } catch (error) {
        if (!(error instanceof TutorialError)) return next(error);
        res.status(error.status).json({ error: I18n.t(error.message, error.values) });
      }
    });
  }

  app.post(ADMIN + '/thumbnail', (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  }, fullAdminOnly, uploadThumbnail);

  admin('get', '/bunny', (_req, res) => res.json({ enabled: bunny.enabled, maxUploadBytes: MAX_UPLOAD_BYTES }));
  admin('get', '/bunny/videos', async (req, res) => {
    const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    const page = typeof req.query.page === 'string' && /^\d{1,6}$/.test(req.query.page) ? Math.max(1, Number(req.query.page)) : 1;
    res.json(await bunny.list({ search, page }));
  }, [bunnyReads]);
  admin('get', '/bunny/videos/:id', async (req, res) => res.json(await bunny.get(req.params.id)), [bunnyReads]);
  admin('post', '/bunny/uploads', async (req, res) => res.json(await uploads.start(req.body, req.session)), [bunnyWrites]);
  admin('put', '/bunny/uploads/:id/location', (req, res) => res.json(uploads.setLocation(req.params.id, req.body?.location, req.session)), [bunnyReads]);
  admin('post', '/bunny/uploads/:id/complete', (req, res) => res.json(uploads.complete(req.params.id, req.session)), [bunnyReads]);

  admin('get', '', (req, res, db) => {
    const rows = makeIndex(db).rows.slice().sort(order);
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 180) : '';
    const fold = value => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const words = fold(query).split(/\s+/).filter(Boolean);
    const status = ['draft', 'published'].includes(req.query.status) ? req.query.status : '';
    const filter = typeof req.query.option === 'string' ? req.query.option : '';
    const categoryOptions = new Map(db.tutorialOptions.map(option => [option.id, option.parentId]));
    const matches = rows.map((item, index) => ({ item, index })).filter(({ item }) => {
      const haystack = fold([item.title, item.description, item.tags, item.keywords, ...Object.values(item.translations?.en || {})].join(' '));
      const matchesOption = !filter || item.optionIds.some(id => id === filter || categoryOptions.get(id) === filter);
      return (!status || item.status === status) && matchesOption && words.every(word => haystack.includes(word));
    });
    const pageSize = 20;
    const pages = Math.max(1, Math.ceil(matches.length / pageSize));
    const page = Math.min(pages, /^\d{1,8}$/.test(req.query.page) ? Math.max(1, Number(req.query.page)) : 1);
    const items = matches.slice((page - 1) * pageSize, page * pageSize).map(({ item, index }) => ({
      id: item.id, title: catalog(item, req.locale).title, status: item.status, featured: item.featured,
      videoStatus: [item.videoStatus, item.partTwo?.videoStatus, item.alternateVideo?.videoStatus, item.alternateVideo?.partTwo?.videoStatus].filter(Boolean).find(status => status !== 'ready') || 'ready',
      videoLanguages: [...new Set([...(item.videoLanguages || []), item.alternateVideo?.language].filter(Boolean))],
      thumbnailUrl: thumbnail(item.thumbnailUrl, Boolean(item.legacyKitId)) || thumbnail(item.bunnyThumbnailUrl) || thumbnail(item.alternateVideo?.bunnyThumbnailUrl) || '',
      canMoveUp: index > 0, canMoveDown: index < rows.length - 1
    }));
    res.json({
      items, page, pages, total: matches.length, options: db.tutorialOptions,
      kits: db.kits.map(kit => ({ id: String(kit.id), name: catalog(kit, req.locale).name, image: thumbnail(kit.image, true) }))
    });
  });

  admin('post', '/options', (req, res, db) => {
    const item = readOption(req.body, db.tutorialOptions);
    db.tutorialOptions.push(item);
    writeDB(db);
    res.status(201).json(item);
  });
  admin('put', '/options/:id', (req, res, db) => {
    const { id } = req.params;
    const index = db.tutorialOptions.findIndex(option => option.id === id);
    if (index < 0) return optionMissing();
    const item = readOption(req.body, db.tutorialOptions, id);
    if (item.kind !== db.tutorialOptions[index].kind && db.tutorials.some(row => row.optionIds.includes(id))) {
      throw new TutorialError(409, 'Ce filtre est associé à un tutoriel.');
    }
    db.tutorialOptions[index] = item;
    writeDB(db);
    res.json(item);
  });
  admin('delete', '/options/:id', (req, res, db) => {
    const { id } = req.params;
    if (!db.tutorialOptions.some(option => option.id === id)) return optionMissing();
    if (db.tutorialOptions.some(option => option.parentId === id)) throw new TutorialError(409, 'Cette catégorie contient des sous-catégories.');
    if (db.tutorials.some(row => row.optionIds.includes(id))) throw new TutorialError(409, 'Ce filtre est associé à un tutoriel.');
    db.tutorialOptions = db.tutorialOptions.filter(option => option.id !== id);
    writeDB(db);
    res.json({ success: true });
  });

  admin('post', '', async (req, res) => {
    const input = await syncBunnyParts(req.body, bunny, { verify: req.body?.status === 'published' });
    if (!currentAdmin(req,res)) return;
    const db = ensureState(readDB());
    const item = readTutorial(input, db);
    db.tutorials.push(item);
    writeDB(db);
    res.status(201).json(item);
  });
  admin('get', '/:id', async (req, res, db) => {
    const item = makeIndex(db).get(req.params.id);
    return item ? res.json(await syncBunnyParts(item, bunny, { preserveStored: true })) : missing();
  });
  admin('get', '/:id/preview', async (req, res, db) => {
    const index = makeIndex(db);
    const item = index.get(req.params.id);
    if (!item) return missing();
    const preview = await syncBunnyParts(item, bunny, { preserveStored: true });
    return res.json(index.detail(preview, req.locale));
  });
  admin('put', '/:id', async (req, res, originalDb) => {
    const original = makeIndex(originalDb).get(req.params.id);
    if (!original) return missing();
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new TutorialError(400, 'Configuration vidéo invalide.');
    const payload = { partTwo: original.partTwo || null, alternateVideo: original.alternateVideo || null, ...req.body };
    const input = await syncBunnyParts(payload, bunny, { verify: payload.status === 'published' });
    if (!currentAdmin(req,res)) return;
    const db = ensureState(readDB());
    const old = makeIndex(db).get(req.params.id);
    if (!old) return missing();
    if (original.updatedAt !== old.updatedAt || (typeof input.updatedAt === 'string' && input.updatedAt !== old.updatedAt)) {
      throw new TutorialError(409, 'Ce tutoriel a été modifié. Rouvrez-le pour charger la dernière version.');
    }
    const item = readTutorial(input, db, old);
    if (item.provider !== old.provider || item.playbackRef !== old.playbackRef) item.legacyEnglishPlayback = '';
    saveRecord(db, item);
    writeDB(db);
    res.json(item);
  });
  admin('post', '/:id/duplicate', (req, res, db) => {
    const original = makeIndex(db).get(req.params.id);
    if (!original) return missing();
    const { legacyKitId, ...copy } = original;
    const now = new Date().toISOString();
    const suffix = I18n.t(' (copie)', [], 'fr');
    const suffixEn = I18n.t(' (copie)', [], 'en');
    const item = {
      ...copy, id: randomUUID(), status: 'draft', featured: false, publishedAt: '', createdAt: now, updatedAt: now,
      position: Date.now(), title: copy.title.slice(0, 180 - suffix.length) + suffix,
      translations: { en: {
        ...copy.translations?.en, title: copy.translations?.en?.title ? copy.translations.en.title.slice(0, 180 - suffixEn.length) + suffixEn : ''
      } }
    };
    db.tutorials.push(item);
    writeDB(db);
    res.status(201).json(item);
  });
  admin('post', '/:id/move', (req, res, db) => {
    const rows = makeIndex(db).rows.slice().sort(order);
    const at = rows.findIndex(item => item.id === req.params.id);
    if (at < 0) return missing();
    const direction = req.body.direction;
    if (!['up', 'down'].includes(direction)) throw new TutorialError(400, 'Déplacement invalide.');
    const target = at + (direction === 'up' ? -1 : 1);
    if (target < 0 || target >= rows.length) return res.json({ success: true });
    [rows[at], rows[target]] = [rows[target], rows[at]];
    rows.forEach((row, index) => {
      if (row.position !== index) saveRecord(db, { ...row, position: index });
    });
    writeDB(db);
    return res.json({ success: true });
  });
  admin('delete', '/:id', (req, res, db) => {
    const item = makeIndex(db).get(req.params.id);
    if (!item) return missing();
    db.tutorials = db.tutorials.filter(row => row.id !== item.id);
    if (item.legacyKitId && !db.removedLegacyTutorials.includes(item.legacyKitId)) db.removedLegacyTutorials.push(item.legacyKitId);
    writeDB(db);
    res.json({ success: true });
  });
}

module.exports = { installTutorialRoutes };
