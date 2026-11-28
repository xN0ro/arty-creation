'use strict';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arty-tutorials-'));
process.env.ARTY_DATA_DIR = dataDir;
const seed = {
  adminEmails: ['owner@example.test'],
  users: [
    { id: 1, email: 'owner@example.test', role: 'admin' },
    { id: 2, email: 'staff@example.test', role: 'staff', emailVerifiedAt: '2025-03-02T00:00:00.000Z' },
    { id: 3, email: 'visitor@example.test', role: 'user' }
  ],
  adminAccessGrants: [{ email: 'staff@example.test', active: true, permissions: ['products', 'categories'] }],
  sessions: ['owner', 'staff', 'visitor'].map((name, index) => ({
    userId: index + 1, email: name + '@example.test',
    tokenHash: crypto.createHash('sha256').update(name).digest('hex'), expiresAt: '2099-01-01T00:00:00.000Z'
  })),
  kits: [
    { id: 42, name: 'Pivoine', image: '/catalog-kit.png', videoTitle: 'Peindre une pivoine',
      videoUrl: 'https://www.youtube.com/watch?v=AbC123xYz_0&t=38', includes: ['Toile'],
      translations: { en: { name: 'Peony', videoTitle: 'Paint a peony', videoUrl: 'https://vimeo.com/12345/abcd123' } },
      createdAt: '2024-02-01T12:00:00.000Z' },
    { id: 43, name: 'Forêt', image: '/painting-kits-page.png', price: 40 }
  ],
  unrelated: { preserve: true }
};
const dbPath = path.join(dataDir, 'db.json');
fs.writeFileSync(dbPath, JSON.stringify(seed));
const core = require('../core-server');
const server = core.app.listen(0, '127.0.0.1');
let origin;

before(async () => {
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => {
  fs.writeFileSync(dbPath, JSON.stringify(seed));
});
after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const admin = '/api/admin/tutorials';
const draft = {
  title: 'Nuages à l’acrylique', description: 'Apprenez les ombres douces.', keywords: 'cumulus', tags: 'paysage, ciel',
  materials: 'Papier\nPeinture', steps: 'Mélangez les couleurs.\nPeignez les ombres.',
  translations: { en: { title: 'Acrylic clouds', description: 'Learn to paint soft shadows.', keywords: 'skyscape',
    materials: 'Paper\nPaint', steps: 'Mix the colours.\nPaint the shadows.' } },
  status: 'draft', provider: 'youtube', externalId: 'AbC123xYz_0', videoStatus: 'ready', durationSeconds: 780,
  thumbnailUrl: '/painting-step.png', featured: true, kitIds: ['42', '43'],
  optionIds: ['acrylic', 'beginner', 'adults']
};

async function call(route, { token, body, method = 'GET', lang = 'fr', redirect = 'follow' } = {}) {
  const response = await fetch(origin + route, {
    method, redirect, headers: {
      'X-Arty-Language': lang, ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && { 'Content-Type': 'application/json' })
    },
    ...(body && { body: JSON.stringify(body) })
  });
  const result = response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text();
  return { status: response.status, headers: response.headers, result };
}

const write = (route, method, body, extra = {}) => call(admin + route, { token: 'owner', method, body, ...extra });

test('legacy kit tutorial migrates additively and resolves numeric aliases in both languages', async () => {
  const legacy = await call('/api/tutorials/42');
  assert.equal(legacy.status, 200);
  assert.equal(legacy.result.title, seed.kits[0].videoTitle);
  assert.equal(legacy.result.player.url, 'https://www.youtube-nocookie.com/embed/AbC123xYz_0?start=38');
  assert.equal(legacy.result.kits[0].path, '/products/pivoine-42');
  const page = await call('/en/tutorials/42', { redirect: 'manual' });
  assert.equal(page.status, 301);
  assert.equal(page.headers.get('location'), '/en/tutorials/kit-42');
  const lesson = await call('/en/tutorials/kit-42');
  assert.equal(lesson.status, 200);
  assert.match(lesson.result, /Paint a peony \| Arty!/);
  assert.match(lesson.result, /hreflang="fr-CA"[^>]+\/tutorials\/kit-42/);
  const localized = (await call('/api/tutorials/kit-42', { lang: 'en' })).result;
  assert.equal(localized.player.url, 'https://player.vimeo.com/video/12345?h=abcd123');
  const overview = (await call('/api/tutorials')).result;
  assert.equal(overview.total, 1);
  assert.ok(!JSON.stringify(overview).includes('AbC123xYz_0'));
  assert.equal((await call('/api/kits/42')).result.videoUrl, seed.kits[0].videoUrl);
  assert.equal(JSON.parse(fs.readFileSync(dbPath)).tutorials, undefined);
});

test('admin permissions, bilingual validation, draft preview and publishing lifecycle', async () => {
  const attempt = await write('', 'POST', draft);
  assert.equal(attempt.status, 201);
  const { id } = attempt.result;
  const denied = await call(admin + '/' + id + '/preview');
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('cache-control'), /no-store/);
  for (const token of ['staff', 'visitor']) {
    assert.equal((await write('', 'GET', undefined, { token })).status, 403);
    assert.equal((await write('/' + id, 'DELETE', undefined, { token })).status, 403);
    assert.equal((await write('/' + id + '/preview', 'GET', undefined, { token })).status, 403);
    assert.equal((await write('/thumbnail', 'POST', {}, { token })).status, 403);
  }
  assert.equal((await call('/api/tutorials/' + id)).status, 404);
  assert.equal((await call('/tutorials/' + id)).status, 404);
  assert.ok(!(await call('/sitemap.xml')).result.includes(id));
  const privatePreview = await write('/' + id + '/preview', 'GET', undefined, { lang: 'en' });
  assert.equal(privatePreview.result.title, 'Acrylic clouds');
  assert.deepEqual(privatePreview.result.steps, ['Mix the colours.', 'Paint the shadows.']);
  assert.equal((await write('', 'POST', { ...draft, durationSeconds: '3e2' }, { lang: 'en' })).result.error,
    'Duration must be between 1 and 86,400 seconds.');
  assert.equal((await write('', 'POST', { ...draft, status: 'published', translations: {} }, { lang: 'en' })).result.error,
    'Add an English title before publishing.');
  assert.equal((await write('', 'POST', { ...draft, playbackRef: 'javascript:alert(1)' })).status, 400);
  assert.equal((await write('', 'POST', { ...draft, status: 'published', videoStatus: 'processing' })).status, 400);
  const published = await write('/' + id, 'PUT', { ...attempt.result, status: 'published' });
  assert.equal(published.status, 200);
  const result = (await call('/api/tutorials/' + id, { lang: 'en' })).result;
  assert.equal(result.title, 'Acrylic clouds');
  assert.deepEqual(result.materials, ['Paper', 'Paint']);
  assert.deepEqual(result.kits.map(kit => kit.name), ['Peony', 'Forêt']);
  assert.equal(result.publishedAt, published.result.publishedAt);
  assert.equal(result.player.kind, 'embed');
  assert.ok((await call('/sitemap.xml')).result.includes('/en/tutorials/' + id));
  const copy = (await write('/' + id + '/duplicate', 'POST', {})).result;
  assert.equal(copy.status, 'draft');
  assert.equal(copy.featured, false);
  assert.equal(copy.translations.en.title, 'Acrylic clouds (copy)');
  assert.notEqual(copy.id, id);
  assert.equal((await call('/api/tutorials/' + copy.id)).status, 404);
  const unpublished = await write('/' + id, 'PUT', { ...published.result, status: 'draft' });
  assert.equal(unpublished.status, 200);
  assert.equal((await call('/api/tutorials/' + id)).status, 404);
  assert.equal((await call('/en/tutorials/' + id)).status, 404);
  assert.equal((await write('/' + id, 'DELETE')).status, 200);
  assert.equal((await write('/' + id + '/preview', 'GET')).status, 404);
});

test('category hierarchy, combined filters, sort order and pagination', async () => {
  const category = (await write('/options', 'POST', { kind: 'category', label: 'Paysages', translations: { en: { label: 'Landscapes' } } })).result;
  const child = (await write('/options', 'POST', { kind: 'category', parentId: category.id, label: 'Ciels', translations: { en: { label: 'Skies' } } })).result;
  const created = [];
  for (let i = 1; i <= 11; i++) {
    const row = await write('', 'POST', { ...draft, status: 'published', title: 'Nuage ' + i,
      translations: { ...draft.translations, en: { ...draft.translations.en, title: 'Cloud ' + i } },
      durationSeconds: 60 * (10 + i), optionIds: [...draft.optionIds, child.id] });
    assert.equal(row.status, 201);
    created.push(row.result);
  }
  const query = new URLSearchParams({ q: 'cumulus OMbrés', technique: 'acrylic', difficulty: 'beginner', audience: 'adults',
    category: category.id, subcategory: child.id, kit: '43', min: '11', max: '21', sort: 'alphabetical' });
  const overview = (await call('/api/tutorials?' + query, { lang: 'en' })).result;
  assert.equal(overview.total, 11);
  assert.equal(overview.pages, 2);
  assert.equal(overview.items.length, 9);
  assert.equal(overview.items[0].title, 'Cloud 1');
  assert.equal(overview.items[8].title, 'Cloud 9');
  assert.equal(overview.options.find(option => option.id === category.id).label, 'Landscapes');
  assert.ok(!overview.options.some(option => option.id === child.id));
  assert.ok(overview.items[0].options.some(option => option.id === category.id));
  assert.ok(!overview.items[0].options.some(option => option.id === child.id));
  assert.equal(overview.featured.length, 3);
  assert.equal(overview.recent.length, 3);
  assert.ok(overview.kits.some(kit => kit.id === '43'));
  const next = (await call('/api/tutorials?' + query + '&page=2&resultsOnly=1', { lang: 'en' })).result;
  assert.equal(next.page, 2);
  assert.deepEqual(next.items.map(item => item.title), ['Cloud 10', 'Cloud 11']);
  assert.equal(next.featured, undefined);
  const otherBound = new URLSearchParams(query);
  otherBound.set('max', '13');
  assert.equal((await call('/api/tutorials?' + otherBound)).result.total, 3);
  const newest = (await call('/api/tutorials?sort=newest')).result.items[0];
  assert.equal(newest.id, created.at(-1).id);
  assert.equal((await call('/api/tutorials?sort=oldest')).result.items[0].id, 'kit-42');
  assert.equal((await write('/options/' + child.id, 'DELETE')).status, 409);
  assert.equal((await write('/options/' + category.id, 'DELETE')).status, 409);
  assert.equal((await write('/' + created[0].id + '/move', 'POST', { direction: 'up' })).status, 200);
  const first = (await call('/api/tutorials?sort=featured')).result.items[0];
  assert.equal(first.id, created[0].id);
  const detail = (await call('/api/tutorials/' + first.id)).result;
  assert.equal(detail.next.id, 'kit-42');
  assert.ok(detail.related.some(item => item.id !== detail.id));
});

test('legacy unpublish and deletion hide playback without disturbing other database fields', async () => {
  const original = (await write('/kit-42', 'GET')).result;
  const updated = await write('/kit-42', 'PUT', { ...original, status: 'draft' });
  assert.equal(updated.status, 200);
  assert.equal((await call('/api/tutorials/42')).status, 404);
  const suppressed = (await call('/api/kits/42', { lang: 'en' })).result;
  assert.equal(suppressed.videoUrl, undefined);
  assert.equal(suppressed.translations.en.videoUrl, undefined);
  assert.equal((await call('/api/admin/kits', { token: 'staff' })).result[0].videoUrl, undefined);
  assert.equal((await write('/kit-42', 'DELETE')).status, 200);
  const current = JSON.parse(fs.readFileSync(dbPath));
  assert.deepEqual(current.unrelated, seed.unrelated);
  assert.deepEqual(current.kits, seed.kits);
  assert.deepEqual(current.removedLegacyTutorials, ['42']);
  assert.equal((await call('/api/tutorials/42')).status, 404);
});

test('two-part lessons support Bunny embeds, combined duration and independent video-language filters', async () => {
  const embed = 'https://player.mediadelivery.net/embed/12345/';
  const partTwo = { provider: 'bunny', videoStatus: 'ready', playbackRef: embed + 'part-two', durationSeconds: 540 };
  const main = { ...draft, provider: 'bunny', playbackRef: embed + 'part-one', durationSeconds: 660 };
  const pending = await write('', 'POST', { ...main, status: 'published', partTwo: { ...partTwo, videoStatus: 'processing' } }, { lang: 'en' });
  assert.equal(pending.status, 400);
  assert.match(pending.result.error, /ready to play for Part 2/);
  const invalid = await write('', 'POST', { ...main, partTwo: { ...partTwo, playbackRef: 'https://example.test/embed/1/2' }, status: 'published' });
  assert.equal(invalid.status, 400);
  assert.equal((await write('', 'POST', { ...main, videoLanguages: ['es'] })).status, 400);

  const created = await write('', 'POST', { ...main, partTwo, videoLanguages: ['fr'], status: 'published' });
  assert.equal(created.status, 201);
  const bilingual = await write('', 'POST', { ...main, title: 'Démonstration bilingue', videoLanguages: ['en', 'fr', 'en'], status: 'published' });
  assert.equal(bilingual.status, 201);
  assert.deepEqual(bilingual.result.videoLanguages, ['fr', 'en']);

  const { id } = created.result;
  const detail = (await call('/api/tutorials/' + id, { lang: 'en' })).result;
  assert.equal(detail.durationSeconds, 1200);
  assert.equal(detail.partCount, 2);
  assert.deepEqual(detail.parts.map(part => [part.player.provider, part.player.url, part.durationSeconds]), [
    ['bunny', embed + 'part-one', 660], ['bunny', embed + 'part-two', 540]
  ]);
  const french = (await call('/api/tutorials?videoLanguage=fr&min=20&max=20', { lang: 'en' })).result;
  assert.equal(french.total, 1);
  assert.equal(french.items[0].id, id);
  assert.ok(!JSON.stringify(french).includes('mediadelivery.net'));
  const english = (await call('/api/tutorials?videoLanguage=en', { lang: 'fr' })).result;
  assert.deepEqual(english.items.map(item => item.id), [bilingual.result.id]);
  assert.equal((await call('/api/tutorials')).result.total, 3);

  const copy = (await write('/' + id + '/duplicate', 'POST', {})).result;
  assert.equal(copy.status, 'draft');
  assert.deepEqual(copy.partTwo, created.result.partTwo);
  assert.equal((await call('/api/tutorials/' + copy.id)).status, 404);
  const removed = await write('/' + id, 'PUT', { ...created.result, partTwo: null });
  assert.equal(removed.status, 200);
  assert.equal((await call('/api/tutorials/' + id)).result.partCount, 1);
});
