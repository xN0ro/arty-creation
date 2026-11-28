'use strict';

const { randomUUID } = require('node:crypto');

const LIBRARY = '12345';
const KEY = 'synthetic-bunny-test-key';
const CDN = 'tutorial-fixture.b-cdn.net';
const ONE = 'd70075ba-a730-43b1-b1c2-300000000001';
const TWO = 'd70075ba-a730-43b1-b1c2-300000000002';
const ENV = { BUNNY_STREAM_LIBRARY_ID: LIBRARY, BUNNY_STREAM_API_KEY: KEY, BUNNY_STREAM_CDN_HOSTNAME: CDN };
const EMBED = 'https://player.mediadelivery.net/embed/' + LIBRARY + '/';

function fixture({ overrideVideo } = {}) {
  const videos = new Map();
  const calls = [];
  const playerStatuses = new Map();
  const playerCalls = [];
  const options = { failAfterCreate: false, suspendCreate: null };
  const add = (data = {}) => {
    const video = { guid: randomUUID(), title: 'Sample clip', videoLibraryId: Number(LIBRARY), isPublic: true,
      length: 60, status: 3, thumbnailFileName: 'thumbnail-custom.jpg', ...data };
    videos.set(video.guid, video);
    return video;
  };
  function reset() {
    calls.length = 0;
    playerCalls.length = 0;
    playerStatuses.clear();
    videos.clear();
    options.failAfterCreate = false;
    options.suspendCreate = null;
    add({ guid: ONE, title: 'Brush basics', length: 660 });
    add({ guid: TWO, title: 'Mixing paint', length: 540 });
  }
  reset();

  const realFetch = global.fetch;
  async function fetch(url, init) {
    const parsed = new URL(url);
    if (['https://player.mediadelivery.net', 'https://iframe.mediadelivery.net'].includes(parsed.origin)) {
      const headers = new Headers(init?.headers);
      playerCalls.push({ url: parsed.href, headers });
      const id = parsed.pathname.match(/^\/embed\/(\d+)\/([\w-]+)\/?$/);
      const status = id?.[1] === LIBRARY && videos.has(id[2]) ? playerStatuses.get(id[2]) ?? 200 : 404;
      return new Response('<!doctype html><title>Bunny Stream player</title>', { status, headers: { 'Content-Type': 'text/html' } });
    }
    if (parsed.origin !== 'https://video.bunnycdn.com') return realFetch(url, init);
    const root = '/library/' + LIBRARY + '/videos';
    const method = init?.method || 'GET';
    calls.push({ method, path: parsed.pathname, search: parsed.search, body: init?.body && JSON.parse(init.body) });
    if (init.headers.AccessKey !== KEY) return new Response('Unauthorized', { status: 401 });
    if (parsed.pathname === root && method === 'POST') {
      const video = add({ title: JSON.parse(init.body).title, status: 0, length: 0, thumbnailFileName: null });
      if (options.suspendCreate) await options.suspendCreate;
      if (options.failAfterCreate) {
        options.failAfterCreate = false;
        return new Response(JSON.stringify({ sensitive: KEY }), { status: 502 });
      }
      return Response.json(video);
    }
    if (parsed.pathname === root && method === 'GET') {
      const query = parsed.searchParams.get('search')?.toLowerCase() || '';
      const page = Number(parsed.searchParams.get('page')) || 1;
      const size = Number(parsed.searchParams.get('itemsPerPage')) || 12;
      const items = [...videos.values()].filter(video => video.title.toLowerCase().includes(query));
      return Response.json({ totalItems: items.length, itemsPerPage: size, items: items.slice((page - 1) * size, page * size) });
    }
    const id = parsed.pathname.slice(root.length + 1);
    const video = videos.get(id);
    if (!video || !parsed.pathname.startsWith(root + '/')) return new Response('', { status: 404 });
    if (method === 'GET') return Response.json({ ...video, ...(overrideVideo?.(id) || {}) });
    if (method === 'POST') {
      video.title = JSON.parse(init.body).title;
      return new Response(null, { status: 204 });
    }
    return new Response('', { status: 405 });
  }

  return { options, videos, calls, playerStatuses, playerCalls, add, reset, fetch, restore: () => { global.fetch = realFetch; } };
}

module.exports = { fixture, ENV, LIBRARY, KEY, CDN, ONE, TWO, EMBED };
