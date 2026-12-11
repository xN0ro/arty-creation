'use strict';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixture, ENV, LIBRARY, KEY, CDN, ONE, TWO, EMBED } = require('./bunny-provider.cjs');
const { createBunnyStream } = require('../bunny-stream');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arty-tutorials-'));
process.env.ARTY_DATA_DIR = dataDir;
Object.assign(process.env, ENV);
const provider = fixture();
global.fetch = provider.fetch;
const seed = {
  adminEmails: ['owner@example.test', 'editor@example.test'],
  users: [
    { id: 1, email: 'owner@example.test', role: 'admin' },
    { id: 2, email: 'staff@example.test', role: 'staff', emailVerifiedAt: '2025-03-02T00:00:00.000Z' },
    { id: 3, email: 'visitor@example.test', role: 'user' },
    { id: 4, email: 'editor@example.test', role: 'admin' }
  ],
  adminAccessGrants: [{ email: 'staff@example.test', active: true, permissions: ['products', 'categories'] }],
  sessions: ['owner', 'staff', 'visitor', 'editor'].map((name, index) => ({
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
  provider.reset();
  fs.writeFileSync(dbPath, JSON.stringify(seed));
});
after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
  provider.restore();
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

async function call(route, { token, body, method = 'GET', lang = 'fr', redirect = 'follow', ip } = {}) {
  const response = await fetch(origin + route, {
    method, redirect, headers: {
      'X-Arty-Language': lang, ...(token && { Authorization: 'Bearer ' + token }), ...(ip && { 'X-Forwarded-For': ip }),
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
  const partTwo = { provider: 'bunny', videoStatus: 'ready', playbackRef: EMBED + TWO, durationSeconds: 1 };
  const main = { ...draft, provider: 'bunny', externalId: '', playbackRef: EMBED + ONE, durationSeconds: 1 };
  provider.videos.get(TWO).status = 2;
  const pending = await write('', 'POST', { ...main, status: 'published', partTwo }, { lang: 'en' });
  assert.equal(pending.status, 409);
  assert.match(pending.result.error, /Part 2 is not ready to publish/);
  const invalid = await write('', 'POST', { ...main, partTwo: { ...partTwo, playbackRef: 'https://example.test/embed/1/2' }, status: 'published' });
  assert.equal(invalid.status, 400);
  assert.equal((await write('', 'POST', { ...main, videoLanguages: ['es'] })).status, 400);

  provider.videos.get(TWO).status = 4;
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
    ['bunny', EMBED + ONE, 660], ['bunny', EMBED + TWO, 540]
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

test('Bunny library is owner-only, localized, paginated and omits the API key', async () => {
  for (let n = 1; n <= 13; n++) provider.add({ title: 'Roses ' + n });
  assert.equal((await call(admin + '/bunny/videos')).status, 401);
  assert.equal((await write('/bunny/videos', 'GET', undefined, { token: 'staff' })).status, 403);
  assert.deepEqual((await write('/bunny', 'GET')).result, { enabled: true, maxUploadBytes: 230_000_000_000 });
  const first = await write('/bunny/videos?q=roses', 'GET');
  assert.equal(first.result.total, 13);
  assert.equal(first.result.items.length, 12);
  assert.equal(first.result.pages, 2);
  assert.equal((await write('/bunny/videos?q=roses&page=2', 'GET')).result.items.length, 1);
  const video = await write('/bunny/videos/' + ONE, 'GET');
  assert.equal(video.result.playbackUrl, EMBED + ONE);
  assert.equal(video.result.thumbnailUrl, 'https://' + CDN + '/' + ONE + '/thumbnail-custom.jpg');
  assert.equal(video.result.durationSeconds, 660);
  assert.ok(!JSON.stringify(video.result).includes(KEY));
  assert.match(video.headers.get('cache-control'), /no-store/);
  const wrong = await write('/bunny/videos/invalid-id', 'GET', undefined, { lang: 'en' });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.result.error, 'Invalid Bunny Stream video ID.');
  const disabled = createBunnyStream({ env: {}, fetchImpl: () => assert.fail('Unconfigured adapter must not send requests') });
  assert.equal(disabled.enabled, false);
  await assert.rejects(disabled.list(), /configurée/);
});

const upload = (name = 'Brush demo.mp4', hex = 'a') =>
  ({ title: name.slice(0, -4), filename: name, size: 10_000, fingerprint: hex.repeat(64) });
const begin = (body, extra) => write('/bunny/uploads', 'POST', body, extra);

test('TUS signatures are scoped, retries reuse the record, and processing can be refreshed', async () => {
  assert.equal((await begin(upload(), { token: 'staff' })).status, 403);
  assert.equal((await begin({ ...upload(), filename: 'payload.zip' })).status, 400);
  const created = await begin(upload());
  assert.equal(created.status, 200);
  const { id, libraryId, endpoint, expiresAt, signature } = created.result.upload;
  assert.equal(endpoint, 'https://video.bunnycdn.com/tusupload');
  assert.equal(libraryId, LIBRARY);
  assert.equal(signature, crypto.createHash('sha256').update(LIBRARY + KEY + expiresAt + id).digest('hex'));
  assert.ok(!JSON.stringify(created.result).includes(KEY));
  assert.equal((await begin(upload(), { token: 'editor' })).status, 409);
  const location = 'https://video.bunnycdn.com/tusupload/' + id;
  assert.equal((await write('/bunny/uploads/' + id + '/location', 'PUT', { location }, { token: 'editor' })).status, 404);
  assert.equal((await write('/bunny/uploads/' + id + '/location', 'PUT', { location: 'https://example.test/tusupload/' + id })).status, 400);
  assert.equal((await write('/bunny/uploads/' + id + '/location', 'PUT', { location })).status, 200);
  const retry = await begin(upload('Renamed demo.mp4'));
  assert.equal(retry.result.upload.id, id);
  assert.equal(retry.result.upload.location, location);
  assert.equal(provider.calls.filter(call => call.method === 'POST' && call.path.endsWith('/videos')).length, 1);
  assert.equal((await write('/bunny/uploads/' + id + '/complete', 'POST', {})).status, 200);
  provider.videos.get(id).status = 2;
  assert.equal((await begin(upload())).result.upload, null);
  assert.equal((await write('/bunny/videos/' + id, 'GET')).result.status, 'processing');
  provider.videos.get(id).status = 3;
  assert.equal((await write('/bunny/videos/' + id, 'GET')).result.status, 'ready');
  assert.equal((await write('/bunny/videos/' + id, 'DELETE')).status, 404);
  assert.ok(provider.videos.has(id));
});

test('a lost create response is recoverable without issuing a duplicate Bunny create', async () => {
  provider.options.failAfterCreate = true;
  const uncertain = await begin(upload('Garden.mp4', 'c'));
  assert.equal(uncertain.status, 502);
  assert.ok(!JSON.stringify(uncertain.result).includes(KEY));
  const recovered = await begin(upload('Garden.mp4', 'c'));
  assert.equal(recovered.status, 200);
  assert.equal(recovered.result.video.title, 'Garden');
  assert.equal(provider.calls.filter(call => call.method === 'POST' && call.path.endsWith('/videos')).length, 1);
});

test('concurrent signatures for the same file share one Bunny record and creation is rate limited', async () => {
  let release;
  provider.options.suspendCreate = new Promise(resolve => { release = resolve; });
  const first = begin(upload('Concurrent.mp4', 'd'), { ip: '192.0.2.80' });
  try {
    for (let round = 0; provider.videos.size === 2 && round < 100; round++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((await begin(upload('Concurrent.mp4', 'd'), { ip: '192.0.2.80' })).status, 409);
  } finally {
    release();
  }
  assert.equal((await first).status, 200);
  for (let count = 2; count < 20; count++) {
    assert.equal((await begin(upload('Concurrent.mp4', 'd'), { ip: '192.0.2.80' })).status, 200);
  }
  assert.equal((await begin(upload('Concurrent.mp4', 'd'), { ip: '192.0.2.80' })).status, 429);
  assert.equal(provider.calls.filter(call => call.method === 'POST' && call.path.endsWith('/videos')).length, 1);
});

test('publication checks both Bunny embeds from the Arty domain and keeps custom thumbnails', async () => {
  const secondEmbed = EMBED.replace('player.', 'iframe.') + TWO + '?autoplay=false';
  const body = { ...draft, thumbnailUrl: '', status: 'draft', provider: 'bunny', externalId: ONE, videoStatus: 'ready',
    partTwo: { provider: 'bunny', externalId: TWO, playbackRef: secondEmbed, videoStatus: 'ready' } };
  provider.videos.get(ONE).status = 1;
  const saved = await write('', 'POST', body);
  assert.equal(saved.status, 201);
  assert.equal(saved.result.videoStatus, 'processing');
  const path = '/' + saved.result.id;
  assert.equal((await call('/api/tutorials' + path)).status, 404);
  const unfinished = await write(path, 'PUT', { ...saved.result, status: 'published', videoStatus: 'ready' }, { lang: 'en' });
  assert.equal(unfinished.status, 409);
  assert.equal(unfinished.result.error, 'Part 1 is not ready to publish in Bunny Stream.');
  assert.ok(!provider.playerCalls.some(call => call.url === EMBED + ONE));

  Object.assign(provider.videos.get(ONE), { status: 4, isPublic: false });
  assert.equal((await write('/bunny/videos/' + ONE, 'GET')).result.status, 'ready');
  const preview = await write(path + '/preview', 'GET');
  assert.equal(preview.result.player.url, EMBED + ONE);
  assert.equal(preview.result.thumbnailUrl, 'https://' + CDN + '/' + ONE + '/thumbnail-custom.jpg');
  assert.equal(preview.result.parts[1].player.url, secondEmbed);
  provider.playerStatuses.set(TWO, 403);
  const denied = await write(path, 'PUT', { ...saved.result, status: 'published' }, { lang: 'en' });
  assert.equal(denied.status, 409);
  assert.equal(denied.result.error, 'The Bunny Stream player for Part 2 is unavailable on Arty. Check the allowed domains and token authentication in Bunny Stream.');
  provider.playerStatuses.set(ONE, 503);
  provider.playerStatuses.delete(TWO);
  const unavailable = await write(path, 'PUT', { ...saved.result, status: 'published' }, { lang: 'en' });
  assert.equal(unavailable.status, 502);
  assert.equal(unavailable.result.error, 'Playback for Part 1 could not be verified. Try again shortly.');
  assert.equal((await call('/api/tutorials' + path)).status, 404);

  provider.playerStatuses.delete(ONE);
  provider.videos.get(TWO).isPublic = false;
  provider.playerCalls.length = 0;
  const publish = await write(path, 'PUT', { ...saved.result, status: 'published', thumbnailUrl: '/painting-step.png' });
  assert.equal(publish.status, 200);
  assert.deepEqual(provider.playerCalls.map(call => call.url).sort(), [EMBED + ONE, secondEmbed].sort());
  for (const { headers } of provider.playerCalls) {
    assert.equal(headers.get('referer'), 'https://creationarty.com/');
    assert.equal(headers.get('accesskey'), null);
    assert.equal(headers.get('authorization'), null);
  }
  assert.equal((await call('/api/tutorials' + path)).result.thumbnailUrl, '/painting-step.png');
  assert.equal((await write(path, 'DELETE')).status, 200);
  assert.ok(provider.videos.has(ONE) && provider.videos.has(TWO));
  assert.ok(!provider.calls.some(call => call.method === 'DELETE'));
});


test('one tutorial selects its language and exposes both playback versions without duplicating cards', async () => {
  const french = { ...draft, status: 'published', videoLanguages: ['fr'], durationSeconds: 180 };
  const alternateVideo = { language: 'en', provider: 'vimeo', externalId: '123456', videoStatus: 'ready', durationSeconds: 210 };
  const created = await write('', 'POST', { ...french, alternateVideo });
  assert.equal(created.status, 201);
  const id = created.result.id;
  const fr = (await call('/api/tutorials/' + id, { lang: 'fr' })).result;
  const en = (await call('/api/tutorials/' + id, { lang: 'en' })).result;
  assert.equal(fr.selectedVideoLanguage, 'fr');
  assert.equal(en.selectedVideoLanguage, 'en');
  assert.equal(fr.player.provider, 'youtube');
  assert.equal(en.player.provider, 'vimeo');
  assert.equal(en.durationSeconds, 210);
  assert.equal(fr.videoVersions.en.parts[0].player.url, en.player.url);
  assert.deepEqual(en.videoLanguages, ['fr', 'en']);
  for (const language of ['fr', 'en']) {
    const list = (await call('/api/tutorials?videoLanguage=' + language)).result;
    assert.equal(list.items.filter(row => row.id === id).length, 1);
    assert.ok(!JSON.stringify(list).includes('player.vimeo.com'));
  }
  assert.equal((await write('', 'POST', { ...french, alternateVideo: { ...alternateVideo, language: 'fr' } })).status, 400);
  assert.equal((await write('', 'POST', { ...french, alternateVideo: { ...alternateVideo, videoStatus: 'pending' } })).status, 400);
  const updated = await write('/' + id, 'PUT', { ...created.result, alternateVideo: null });
  assert.equal(updated.status, 200);
  const fallback = (await call('/api/tutorials/' + id, { lang: 'en' })).result;
  assert.equal(fallback.selectedVideoLanguage, 'fr');
  assert.equal(fallback.player.provider, 'youtube');
});
test('Bunny language versions are independently verified', async () => {
  const main = { ...draft, status: 'published', videoLanguages: ['fr'], provider: 'bunny', externalId: '', playbackRef: EMBED + ONE };
  const alternateVideo = { language: 'en', provider: 'bunny', externalId: '', playbackRef: EMBED + TWO, videoStatus: 'ready' };
  provider.videos.get(TWO).status = 2;
  assert.equal((await write('', 'POST', { ...main, alternateVideo })).status, 409);
  provider.videos.get(TWO).status = 4;
  const result = await write('', 'POST', { ...main, alternateVideo });
  assert.equal(result.status, 201);
  const item = (await call('/api/tutorials/' + result.result.id, { lang: 'en' })).result;
  assert.equal(item.player.url, EMBED + TWO);
  assert.equal(item.durationSeconds, 540);
  assert.equal(item.partCount, 1);
  assert.equal(item.videoVersions.fr.parts[0].player.url, EMBED + ONE);
});
