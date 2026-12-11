'use strict';

const { createHash } = require('node:crypto');
const { DEFAULT_MARKETING_CONFIG } = require('./marketing-core');
const { TutorialError } = require('./tutorial-catalog');

const API = 'https://video.bunnycdn.com';
const TUS_ENDPOINT = API + '/tusupload';
const MAX_UPLOAD_BYTES = 230_000_000_000;
const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const LIBRARY_ID = /^[1-9]\d{0,14}$/;
const PLAYER_HOSTS = ['player.mediadelivery.net', 'iframe.mediadelivery.net'];
const PLAYER_REFERRER = new URL(DEFAULT_MARKETING_CONFIG.siteUrl).origin + '/';
const VIDEO_FILE = /\.(mp4|m4v|mov|mkv|webm|avi|flv|wmv|ts|amv|mpeg|mpg|mpe|m2ts|mts|4mv|vod)$/i;
const UPLOAD_MARKER = / \[Arty upload [0-9a-f]{24}\]$/;

function streamError(status, message) {
  return new TutorialError(status, message);
}

function cdnOrigin(value) {
  const hostname = String(value ?? '').trim().replace(/^https:\/\//i, '').replace(/\/$/, '');
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i.test(hostname)
    ? 'https://' + hostname.toLowerCase() : '';
}

function parseEmbed(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    const match = url.pathname.match(/^\/embed\/(\d+)\/([0-9a-f-]+)\/?$/i);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !PLAYER_HOSTS.includes(url.hostname) || !match || !GUID.test(match[2])) return null;
    return { libraryId: match[1], id: match[2].toLowerCase(), url: url.href };
  } catch {
    return null;
  }
}

function tusLocation(value, base = TUS_ENDPOINT) {
  if (typeof value !== 'string' || !value || value.length > 2048) return '';
  try {
    const url = new URL(value, base);
    return url.origin === API && !url.username && !url.password && !url.hash &&
      (url.pathname.startsWith('/tusupload/') || (url.pathname === '/tusupload' && url.search))
      ? url.href : '';
  } catch {
    return '';
  }
}

function uploadInput(input) {
  const title = typeof input?.title === 'string' ? input.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  const filename = typeof input?.filename === 'string' ? input.filename : '';
  const fingerprint = typeof input?.fingerprint === 'string' ? input.fingerprint.toLowerCase() : '';
  if (!title || title.length > 160 || filename.length > 512 || !VIDEO_FILE.test(filename) || !/^[0-9a-f]{64}$/.test(fingerprint) ||
      !Number.isSafeInteger(input?.size) || input.size < 1 || input.size > MAX_UPLOAD_BYTES) {
    throw streamError(400, 'Choisissez un fichier vidéo pris en charge de 230 Go ou moins.');
  }
  return { title, fingerprint, size: input.size };
}

function createBunnyStream({ env = process.env, fetchImpl = (...args) => fetch(...args), now = Date.now } = {}) {
  const libraryId = String(env.BUNNY_STREAM_LIBRARY_ID ?? '').trim();
  const apiKey = String(env.BUNNY_STREAM_API_KEY ?? '').trim();
  const cdn = cdnOrigin(env.BUNNY_STREAM_CDN_HOSTNAME);
  const enabled = LIBRARY_ID.test(libraryId) && !!apiKey && !!cdn;
  const root = '/library/' + libraryId + '/videos';

  function requireConfig() {
    if (!enabled) throw streamError(503, 'La connexion à Bunny Stream n’est pas configurée.');
  }

  async function request(path = '', options = {}) {
    requireConfig();
    let response;
    try {
      response = await fetchImpl(API + root + path, {
        method: options.method || 'GET', redirect: 'error', signal: AbortSignal.timeout(8500),
        headers: { Accept: 'application/json', AccessKey: apiKey, ...(options.body && { 'Content-Type': 'application/json' }) },
        ...(options.body && { body: JSON.stringify(options.body) })
      });
    } catch {
      throw streamError(502, 'Bunny Stream est temporairement indisponible. Réessayez.');
    }
    if (!response.ok) {
      const status = response.status;
      const error = status === 404 ? streamError(404, 'Cette vidéo est introuvable dans Bunny Stream.')
        : status === 429 ? streamError(429, 'Bunny Stream reçoit trop de demandes. Réessayez dans un instant.')
        : [401, 403].includes(status) ? streamError(503, 'Bunny Stream a refusé la connexion à la vidéothèque.')
        : streamError(502, 'Bunny Stream est temporairement indisponible. Réessayez.');
      error.providerStatus = status;
      throw error;
    }
    if (options.noContent) return;
    try {
      return await response.json();
    } catch {
      throw streamError(502, 'Bunny Stream a renvoyé une réponse inattendue.');
    }
  }

  function video(raw) {
    const id = typeof raw?.guid === 'string' ? raw.guid.toLowerCase() : '';
    if (!GUID.test(id) || String(raw.videoLibraryId ?? libraryId) !== libraryId) {
      throw streamError(502, 'Bunny Stream a renvoyé une réponse inattendue.');
    }
    const sourceStatus = Number.isInteger(raw.status) ? raw.status : -1;
    const status = [3, 4].includes(sourceStatus) ? 'ready'
      : [5, 8].includes(sourceStatus) ? 'failed' : [1, 2, 7].includes(sourceStatus) ? 'processing' : 'pending';
    const thumbnailFile = typeof raw.thumbnailFileName === 'string' && /^[a-z0-9_-][a-z0-9_.-]{0,180}\.(?:jpg|jpeg|png|webp)$/i.test(raw.thumbnailFileName)
      ? raw.thumbnailFileName : (Number(raw.thumbnailCount) > 0 || status === 'ready' ? 'thumbnail.jpg' : '');
    const duration = Number(raw.length);
    return {
      id, title: String(raw.title || '').replace(UPLOAD_MARKER, '').slice(0, 255), status, sourceStatus,
      durationSeconds: Number.isFinite(duration) && duration >= 1 ? Math.floor(duration) : null,
      encodeProgress: Number.isFinite(raw.encodeProgress) ? Math.max(0, Math.min(100, Math.round(raw.encodeProgress))) : null,
      thumbnailUrl: thumbnailFile ? cdn + '/' + id + '/' + encodeURIComponent(thumbnailFile) : '',
      playbackUrl: 'https://player.mediadelivery.net/embed/' + libraryId + '/' + id
    };
  }

  async function list({ search = '', page = 1, size = 12 } = {}) {
    const params = new URLSearchParams({ page: String(page), itemsPerPage: String(size), orderBy: 'date', search });
    const data = await request('?' + params);
    const total = Number(data?.totalItems);
    if (!Number.isSafeInteger(total) || total < 0 || (data?.items != null && !Array.isArray(data.items))) {
      throw streamError(502, 'Bunny Stream a renvoyé une réponse inattendue.');
    }
    return { items: (data.items || []).map(video), page, total, pages: Math.max(1, Math.ceil(total / (Number(data.itemsPerPage) || size))) };
  }

  async function get(id) {
    if (!GUID.test(String(id))) throw streamError(400, 'Identifiant vidéo Bunny Stream invalide.');
    const result = video(await request('/' + id));
    if (result.id !== String(id).toLowerCase()) throw streamError(502, 'Bunny Stream a renvoyé une réponse inattendue.');
    return result;
  }

  async function verifyPlayback(playbackUrl) {
    const embed = parseEmbed(playbackUrl);
    if (!embed || embed.libraryId !== libraryId) throw streamError(400, 'Identifiant vidéo Bunny Stream invalide.');
    let response;
    try {
      // The iframe sends the site origin. Match that request without the library credentials.
      response = await fetchImpl(embed.url, {
        redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Accept: 'text/html', Referer: PLAYER_REFERRER }
      });
    } catch {
      throw streamError(502, 'La lecture de la partie {0} n’a pas pu être vérifiée. Réessayez dans un instant.');
    }
    if (response.body) response.body.cancel().catch(() => {});
    if ([401, 403, 404].includes(response.status)) {
      throw streamError(409, 'Le lecteur Bunny Stream de la partie {0} est inaccessible sur Arty. Vérifiez les domaines autorisés et l’authentification par jeton dans Bunny Stream.');
    }
    if (!response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') || '')) {
      throw streamError(502, 'La lecture de la partie {0} n’a pas pu être vérifiée. Réessayez dans un instant.');
    }
  }

  function sign(id) {
    requireConfig();
    const expiresAt = Math.floor(now() / 1000) + 90 * 60;
    const signature = createHash('sha256').update(libraryId + apiKey + expiresAt + id).digest('hex');
    return { endpoint: TUS_ENDPOINT, libraryId, id, expiresAt, signature };
  }

  async function create(title) {
    return video(await request('', { method: 'POST', body: { title } }));
  }

  async function recover(marker) {
    const result = await request('?' + new URLSearchParams({ search: marker, itemsPerPage: '10' }));
    const match = result?.items?.find(item => typeof item.title === 'string' && item.title.endsWith(' [Arty upload ' + marker + ']'));
    return match ? video(match) : null;
  }

  function rename(id, title) {
    return request('/' + id, { method: 'POST', body: { title }, noContent: true });
  }

  return { enabled, libraryId, requireConfig, list, get, verifyPlayback, create, recover, rename, sign };
}

function bunnyReference(video, libraryId) {
  const embed = parseEmbed(video.playbackRef);
  const suppliedId = typeof video.externalId === 'string' ? video.externalId.trim().toLowerCase() : '';
  const suppliedUrl = typeof video.playbackRef === 'string' ? video.playbackRef.trim() : '';
  if (embed && embed.libraryId !== libraryId) throw streamError(400, 'Choisissez une vidéo de la vidéothèque Bunny Stream configurée.');
  if ((video.playbackRef != null && typeof video.playbackRef !== 'string') ||
      (video.externalId != null && typeof video.externalId !== 'string') ||
      (suppliedUrl && !embed) || (suppliedId && !GUID.test(suppliedId)) ||
      (embed && suppliedId && suppliedId !== embed.id) || !(embed || suppliedId)) {
    throw streamError(400, 'Identifiant vidéo Bunny Stream invalide.');
  }
  return { id: embed?.id || suppliedId, url: embed?.url };
}

async function syncBunnyParts(input, stream, { verify = false, preserveStored = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const lookups = new Map();
  const playbackChecks = new Map();
  async function sync(part, index) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return part;
    const { bunnyThumbnailUrl, bunnyVideoTitle, ...video } = part;
    if (part.provider !== 'bunny') return video;
    try {
      stream.requireConfig();
      const { id, url } = bunnyReference(part, stream.libraryId);
      if (!lookups.has(id)) lookups.set(id, stream.get(id));
      const current = await lookups.get(id);
      const playbackRef = url || current.playbackUrl;
      if (verify) {
        if (current.status !== 'ready') throw streamError(409, 'La partie {0} n’est pas prête à être publiée dans Bunny Stream.');
        if (!playbackChecks.has(playbackRef)) playbackChecks.set(playbackRef, stream.verifyPlayback(playbackRef));
        await playbackChecks.get(playbackRef);
      }
      return {
        ...video, externalId: current.id, playbackRef, durationSeconds: current.durationSeconds,
        videoStatus: current.status, bunnyThumbnailUrl: current.thumbnailUrl, bunnyVideoTitle: current.title
      };
    } catch (error) {
      if (!verify) return preserveStored ? part : video;
      if (error instanceof TutorialError) throw new TutorialError(error.status, error.message, [index]);
      throw error;
    }
  }
  const alt = input.alternateVideo;
  const [first, second, other, otherSecond] = await Promise.all([
    sync(input, 1), sync(input.partTwo, 2), sync(alt, 1), sync(alt?.partTwo, 2)
  ]);
  const result = Object.hasOwn(input, 'partTwo') ? { ...first, partTwo: second } : first;
  if (Object.hasOwn(input, 'alternateVideo')) result.alternateVideo = other && typeof other === 'object' && !Array.isArray(other)
    ? { ...other, partTwo: otherSecond || null } : other;
  return result;
}

module.exports = { createBunnyStream, syncBunnyParts, tusLocation, uploadInput, MAX_UPLOAD_BYTES };
