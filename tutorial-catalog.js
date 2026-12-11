'use strict';

const { randomUUID } = require('node:crypto');
const { I18n, catalog } = require('./localization');
const { withCatalogCopy } = require('./catalog-copy');
const marketing = require('./marketing-core');

const OPTION_TYPES = ['technique', 'difficulty', 'audience', 'category'];
const PROVIDERS = ['youtube', 'vimeo', 'external', 'bunny', 'legacy'];
const VIDEO_STATES = ['pending', 'processing', 'ready', 'failed'];
const VIDEO_LANGUAGES = ['fr', 'en'];
const TEXT_LIMITS = { title: 180, description: 6000, keywords: 1000, tags: 1000, materials: 4000, steps: 12000 };
const PAGE_SIZE = 9;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/i;
const MEDIA_PATTERN = /\.(mp4|webm|ogv|ogg|m4v|m3u8)$/i;
const DUR_MAX = 86400;

class TutorialError extends Error {
  constructor(status, key, values = []) {
    super(key);
    this.status = status;
    this.values = values;
  }
}
const invalid = (key, values) => { throw new TutorialError(400, key, values); };

function text(value, max, multiline = false) {
  if (value == null) return '';
  if (typeof value !== 'string') invalid('Texte invalide.');
  const cleaned = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(multiline ? /[\t ]+/g : /\s+/g, ' ').trim();
  if (cleaned.length > max) invalid('La longueur maximale est de {0} caractères.', [max]);
  return cleaned;
}

function trustedUrl(value, { relative = true, old = false } = {}) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(value.trim())) return null;
  const raw = value.trim();
  try {
    if (relative && /^\/(?!\/)/.test(raw)) {
      const local = new URL(raw, 'https://local.invalid');
      return { url: local, reference: local.pathname + local.search + local.hash, local: true };
    }
    if (!/^https:\/\//i.test(raw) && !(old && /^http:\/\//i.test(raw))) return null;
    const url = new URL(raw);
    if ((url.protocol !== 'https:' && !(old && url.protocol === 'http:')) || url.username || url.password) return null;
    return { url, reference: url.href, local: false };
  } catch {
    return null;
  }
}

function thumbnail(value, old = false) {
  if (old && typeof value === 'string' && /^[\w.-]+\.(png|jpe?g|webp|avif|gif)$/i.test(value)) value = '/' + value;
  return trustedUrl(value, { old })?.reference || '';
}

function playback(provider, reference, externalId) {
  const target = trustedUrl(reference, { old: provider === 'legacy' });
  const url = target?.url;
  const host = url?.hostname.replace(/^www\./, '');
  const isYouTube = ['youtube.com', 'm.youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(host);
  const isVimeo = ['vimeo.com', 'player.vimeo.com'].includes(host);
  if (provider === 'youtube' || (provider === 'legacy' && isYouTube)) {
    const id = isYouTube
      ? (host === 'youtu.be' ? url.pathname.split('/')[1] : url.searchParams.get('v') || url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1])
      : externalId;
    if (!/^[\w-]{11}$/.test(id || '') || (reference && !isYouTube)) return null;
    const start = url?.searchParams.get('start') || url?.searchParams.get('t');
    const query = /^\d{1,6}s?$/.test(start || '') ? '?start=' + parseInt(start, 10) : '';
    return { kind: 'embed', provider: 'youtube', url: 'https://www.youtube-nocookie.com/embed/' + id + query };
  }
  if (provider === 'vimeo' || (provider === 'legacy' && isVimeo)) {
    const id = isVimeo ? url.pathname.match(/(?:^|\/)(\d+)(?:\/|$)/)?.[1] : externalId;
    if (!/^\d{1,20}$/.test(id || '') || (reference && !isVimeo)) return null;
    const hash = url?.searchParams.get('h') || url?.pathname.match(/\/\d+\/([a-z0-9]+)\/?$/i)?.[1];
    return { kind: 'embed', provider: 'vimeo', url: 'https://player.vimeo.com/video/' + id + (/^[a-z0-9]+$/i.test(hash || '') ? '?h=' + hash : '') };
  }
  if (provider === 'bunny') {
    if (!['iframe.mediadelivery.net', 'player.mediadelivery.net'].includes(host) ||
      !/^\/embed\/\d+\/[\w-]+\/?$/.test(url.pathname)) return null;
    return { kind: 'embed', provider: 'bunny', url: target.reference };
  }
  if (!target) return null;
  if (MEDIA_PATTERN.test(url.pathname)) return { kind: 'native', url: target.reference };
  if (provider === 'legacy' && !target.local) {
    const videoId = host === 'drive.google.com' && url.pathname.match(/^\/file\/d\/([\w-]+)\/(?:view|preview)\/?$/)?.[1];
    return { kind: 'embed', sandbox: true, url: videoId ? 'https://drive.google.com/file/d/' + videoId + '/preview' : target.reference };
  }
  return null;
}

function option(id, kind, label, en, parentId = '') {
  return { id, kind, label, parentId, translations: { en: { label: en } } };
}
const DEFAULT_OPTIONS = [
  option('acrylic', 'technique', 'Acrylique', 'Acrylic'),
  option('watercolour', 'technique', 'Aquarelle', 'Watercolour'),
  option('beginner', 'difficulty', 'Débutant', 'Beginner'),
  option('intermediate', 'difficulty', 'Intermédiaire', 'Intermediate'),
  option('advanced', 'difficulty', 'Avancé', 'Advanced'),
  option('adults', 'audience', 'Adultes', 'Adults'),
  option('children', 'audience', 'Enfants', 'Children')
];

function ensureState(db) {
  if (!Array.isArray(db.tutorials)) db.tutorials = [];
  if (!Array.isArray(db.tutorialOptions)) db.tutorialOptions = structuredClone(DEFAULT_OPTIONS);
  if (!Array.isArray(db.removedLegacyTutorials)) db.removedLegacyTutorials = [];
  return db;
}

function idSet(values, limit = 80) {
  if (!Array.isArray(values) || values.length > limit || values.some(value => typeof value !== 'string' || !ID_PATTERN.test(value))) {
    invalid('Sélection de tutoriel invalide.');
  }
  return [...new Set(values)];
}

function readOption(input, options, id = randomUUID()) {
  const label = text(input.label, 90);
  const labelEn = text(input.translations?.en?.label, 90);
  if (!label || !labelEn) invalid('Saisissez un libellé en français et en anglais.');
  if (!OPTION_TYPES.includes(input.kind)) invalid('Type de filtre invalide.');
  const parentId = text(input.parentId, 80);
  if (parentId && (input.kind !== 'category' || parentId === id ||
    !options.some(item => item.id === parentId && item.kind === 'category' && !item.parentId))) {
    invalid('Choisissez une catégorie principale valide.');
  }
  const children = options.some(item => item.parentId === id);
  if (children && (parentId || input.kind !== 'category')) invalid('Cette catégorie contient des sous-catégories.');
  const duplicate = options.some(item => item.id !== id && item.kind === input.kind && item.parentId === parentId &&
    (fold(item.label) === fold(label) || fold(item.translations?.en?.label) === fold(labelEn)));
  if (duplicate) invalid('Ce libellé est déjà utilisé.');
  return option(id, input.kind, label, labelEn, parentId);
}

function readVideo(input, existing = {}) {
  const provider = input.provider || 'external';
  const videoStatus = input.videoStatus || 'pending';
  if (!PROVIDERS.includes(provider) || !VIDEO_STATES.includes(videoStatus)) invalid('Configuration vidéo invalide.');
  const externalId = text(input.externalId, 160);
  const playbackRef = text(input.playbackRef, 2048);
  const keepLegacyRef = provider === 'legacy' && existing.provider === 'legacy' && playbackRef === existing.playbackRef;
  if (provider === 'legacy' && !keepLegacyRef) invalid('Choisissez un fournisseur vidéo actuel.');
  if (playbackRef && !trustedUrl(playbackRef, { old: keepLegacyRef })) {
    invalid('Saisissez une URL HTTPS ou un chemin local valide.');
  }
  const seconds = input.durationSeconds ?? '';
  let durationSeconds = null;
  if (seconds !== '') {
    const number = Number(seconds);
    const numeric = typeof seconds === 'number' || (typeof seconds === 'string' && /^\d+$/.test(seconds));
    if (provider === 'bunny' && (!numeric || !Number.isInteger(number) || number < 1 || number > 259200)) {
      invalid('La durée d’une vidéo Bunny Stream doit être comprise entre 1 et 259 200 secondes.');
    }
    if (provider !== 'bunny' && (!numeric || !Number.isInteger(number) || number < 1 || number > DUR_MAX)) {
      invalid('La durée doit être comprise entre 1 et 86 400 secondes.');
    }
    durationSeconds = number;
  }
  const sameBunny = provider === 'bunny' && existing.provider === 'bunny' &&
    externalId === existing.externalId && playbackRef === existing.playbackRef;
  const bunnyThumbnailUrl = provider === 'bunny' ? thumbnail(input.bunnyThumbnailUrl ?? (sameBunny ? existing.bunnyThumbnailUrl : '')) : '';
  const bunnyVideoTitle = provider === 'bunny' ? text(input.bunnyVideoTitle ?? (sameBunny ? existing.bunnyVideoTitle : ''), 255) : '';
  return { provider, videoStatus, externalId, playbackRef, durationSeconds, bunnyThumbnailUrl, bunnyVideoTitle };
}

function videoLanguages(values = []) {
  if (!Array.isArray(values) || values.some(value => !VIDEO_LANGUAGES.includes(value))) {
    invalid('Choisissez le français, l’anglais ou les deux.');
  }
  return VIDEO_LANGUAGES.filter(code => values.includes(code));
}

function readTutorial(input, db, existing = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Configuration vidéo invalide.');
  const record = {};
  const translations = { en: {} };
  for (const [field, max] of Object.entries(TEXT_LIMITS)) {
    const multiline = !['title', 'keywords', 'tags'].includes(field);
    record[field] = text(input[field], max, multiline);
    translations.en[field] = text(input.translations?.en?.[field], max, multiline);
  }
  if (!record.title) invalid('Saisissez un titre en français.');
  record.translations = translations;
  record.status = input.status === 'published' ? 'published' : 'draft';
  if (!['published', 'draft'].includes(input.status)) invalid('Statut de publication invalide.');
  record.featured = input.featured === true;
  Object.assign(record, readVideo(input, existing));
  record.videoLanguages = videoLanguages(input.videoLanguages ?? existing.videoLanguages);
  record.partTwo = existing.partTwo || null;
  if (Object.hasOwn(input, 'partTwo')) {
    if (input.partTwo !== null && (typeof input.partTwo !== 'object' || Array.isArray(input.partTwo))) {
      invalid('Configuration vidéo invalide.');
    }
    record.partTwo = input.partTwo && readVideo(input.partTwo, existing.partTwo || {});
  }
  record.alternateVideo = existing.alternateVideo || null;
  if (Object.hasOwn(input, 'alternateVideo')) {
    const alternate = input.alternateVideo;
    if (alternate !== null && (!alternate || typeof alternate !== 'object' || Array.isArray(alternate))) invalid('Configuration vidéo invalide.');
    if (alternate) {
      if (!VIDEO_LANGUAGES.includes(alternate.language)) invalid('Choisissez la langue de la deuxième version.');
      if (alternate.partTwo != null && (typeof alternate.partTwo !== 'object' || Array.isArray(alternate.partTwo))) invalid('Configuration vidéo invalide.');
      record.alternateVideo = { ...readVideo(alternate, existing.alternateVideo || {}), language: alternate.language,
        partTwo: alternate.partTwo ? readVideo(alternate.partTwo, existing.alternateVideo?.partTwo || {}) : null };
    } else record.alternateVideo = null;
  }
  if (record.alternateVideo && (record.videoLanguages.length !== 1 || record.videoLanguages.includes(record.alternateVideo.language))) {
    invalid('Les deux versions doivent avoir des langues différentes.');
  }
  record.thumbnailUrl = text(input.thumbnailUrl, 2048);
  if (record.thumbnailUrl && !thumbnail(record.thumbnailUrl, record.thumbnailUrl === existing.thumbnailUrl)) {
    invalid('Saisissez une URL de miniature valide.');
  }
  record.kitIds = idSet(input.kitIds || []);
  const requestedKits = new Set(db.kits.map(kit => String(kit.id)));
  const existingKits = new Set(existing.kitIds || []);
  if (record.kitIds.some(id => !requestedKits.has(id) && !existingKits.has(id))) invalid('Un des kits sélectionnés est introuvable.');
  record.optionIds = idSet(input.optionIds || []);
  const options = new Map(db.tutorialOptions.map(item => [item.id, item]));
  if (record.optionIds.some(id => !options.has(id)) ||
    record.optionIds.filter(id => options.get(id).kind === 'difficulty').length > 1) invalid('Sélection de filtres invalide.');

  if (record.status === 'published') {
    if (!existing.legacyKitId && !record.translations.en.title) invalid('Ajoutez un titre en anglais avant de publier.');
    const player = playback(record.provider, record.playbackRef, record.externalId);
    if (record.videoStatus !== 'ready' || !player) invalid('Une vidéo valide et prête à la lecture est requise pour publier.');
    if (record.partTwo) {
      const next = playback(record.partTwo.provider, record.partTwo.playbackRef, record.partTwo.externalId);
      if (record.partTwo.videoStatus !== 'ready' || !next) invalid('Ajoutez une vidéo valide et prête à lire pour la partie 2.');
    }
    if (record.alternateVideo) {
      for (const video of [record.alternateVideo, record.alternateVideo.partTwo].filter(Boolean)) {
        if (video.videoStatus !== 'ready' || !playback(video.provider, video.playbackRef, video.externalId)) {
          invalid('La deuxième version doit être prête à la lecture avant la publication.');
        }
      }
    }
  }
  const now = new Date().toISOString();
  return {
    ...existing, ...record, id: existing.id || randomUUID(), createdAt: existing.createdAt ?? now,
    updatedAt: now, publishedAt: existing.publishedAt || (record.status === 'published' ? now : ''),
    position: existing.position ?? Date.now()
  };
}

function fold(value) {
  return String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function legacyRows(db) {
  const removed = new Set(db.removedLegacyTutorials);
  const existing = new Set(db.tutorials.map(row => row.legacyKitId).filter(Boolean));
  return db.kits.flatMap((raw, index) => {
    const kitId = String(raw.id ?? '');
    if (!ID_PATTERN.test(kitId) || removed.has(kitId) || existing.has(kitId)) return [];
    const kit = withCatalogCopy(raw);
    const fr = catalog(kit, 'fr');
    const en = catalog(kit, 'en');
    const frVideo = typeof fr.videoUrl === 'string' ? fr.videoUrl.trim() : '';
    const enVideo = typeof en.videoUrl === 'string' ? en.videoUrl.trim() : '';
    if (!frVideo && !enVideo) return [];
    return [{
      id: 'kit-' + kitId, legacyKitId: kitId, status: 'published', featured: false, position: index,
      title: fr.videoTitle || I18n.t('Tutoriel · {0}', [fr.name], 'fr'),
      description: fr.shortDesc || fr.description || '', materials: (fr.includes || []).join?.('\n') || '',
      keywords: '', tags: '', steps: '', provider: 'legacy', videoStatus: 'ready', externalId: '',
      playbackRef: frVideo || enVideo, legacyEnglishPlayback: enVideo && enVideo !== frVideo ? enVideo : '',
      thumbnailUrl: thumbnail(fr.image, true), optionIds: [], kitIds: [kitId], durationSeconds: null,
      createdAt: raw.createdAt || '', publishedAt: raw.createdAt || '', updatedAt: raw.updatedAt || '',
      translations: { en: {
        title: en.videoTitle || I18n.t('Tutoriel · {0}', [en.name], 'en'),
        description: en.shortDesc || en.description || '', materials: (en.includes || []).join?.('\n') || ''
      } }
    }];
  });
}

function mediaParts(video, reference = video.playbackRef) {
  return [video, video.partTwo].filter(Boolean).map((part, index) => ({
    player: part.videoStatus === 'ready' ? playback(part.provider, index === 0 ? reference : part.playbackRef, part.externalId) : null,
    durationSeconds: part.durationSeconds ?? null
  }));
}
function totalDuration(parts) {
  return parts.every(part => part.durationSeconds) ? parts.reduce((sum, part) => sum + part.durationSeconds, 0) : null;
}
function availableLanguages(row) {
  return VIDEO_LANGUAGES.filter(code => (row.videoLanguages || []).includes(code) || row.alternateVideo?.language === code);
}
function mediaSelection(row, language) {
  const versions = {};
  if (row.alternateVideo && row.videoLanguages?.length === 1) {
    versions[row.videoLanguages[0]] = mediaParts(row);
    versions[row.alternateVideo.language] = mediaParts(row.alternateVideo);
  } else if (row.provider === 'legacy' && row.legacyEnglishPlayback) {
    const french = mediaParts(row), english = mediaParts(row, row.legacyEnglishPlayback);
    if (french[0].player && english[0].player) { versions.fr = french; versions.en = english; }
  }
  const codes = VIDEO_LANGUAGES.filter(code => versions[code]);
  const declared = availableLanguages(row);
  const selected = codes.length ? (codes.includes(language) ? language : codes[0])
    : (declared.includes(language) ? language : declared[0] || '');
  const parts = versions[selected] || mediaParts(row, language === 'en' && row.provider === 'legacy' ? row.legacyEnglishPlayback || row.playbackRef : row.playbackRef);
  return { parts, selected, versions: Object.fromEntries(codes.map(code => [code, {
    parts: versions[code], durationSeconds: totalDuration(versions[code])
  }])) };
}

function makeIndex(db) {
  ensureState(db);
  const rows = [...db.tutorials, ...legacyRows(db)];
  const byId = new Map(rows.map(row => [row.id, row]));
  const optionRows = db.tutorialOptions;
  const options = new Map(optionRows.map(item => [item.id, item]));
  const config = marketing.normalizeMarketingConfig(db.marketingConfig);
  const kits = new Map(db.kits.map(raw => [String(raw.id), {
    ...withCatalogCopy(raw), publicPath: marketing.pathFor('product', marketing.entitySlug(config, 'product', raw))
  }]));
  const published = rows.filter(row => row.status === 'published');
  const ordered = published.slice().sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const locales = new Map();

  function view(row, language) {
    const item = catalog(row, language);
    const visibleOptions = new Set(row.optionIds.map(id => options.get(id)?.parentId || id));
    const rowOptions = [...visibleOptions].map(id => options.get(id)).filter(Boolean).map(option => catalog(option, language));
    const linkedKits = row.kitIds.map(id => kits.get(id)).filter(Boolean).map(kit => ({
      id: String(kit.id), name: catalog(kit, language).name, image: thumbnail(kit.image, true), path: kit.publicPath
    }));
    const media = mediaSelection(row, language);
    return {
      id: item.id, title: item.title, description: item.description || '',
      thumbnailUrl: thumbnail(item.thumbnailUrl, Boolean(item.legacyKitId)) || thumbnail(item.bunnyThumbnailUrl) ||
        thumbnail(item.alternateVideo?.bunnyThumbnailUrl) || thumbnail(item.partTwo?.bunnyThumbnailUrl) || linkedKits.find(kit => kit.image)?.image || '',
      durationSeconds: totalDuration(media.parts), partCount: media.parts.length,
      videoLanguages: availableLanguages(row), selectedVideoLanguage: media.selected, featured: item.featured, publishedAt: item.publishedAt,
      options: rowOptions.map(({ id, kind, label, parentId }) => ({ id, kind, label, parentId })),
      kits: linkedKits, tags: (item.tags || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean)
    };
  }

  function detail(row, language) {
    const item = catalog(row, language);
    const media = mediaSelection(row, language);
    const parts = media.parts;
    const player = parts[0]?.player || null;
    return {
      ...view(row, language),
      materials: (item.materials || '').split('\n').map(s => s.trim()).filter(Boolean),
      steps: (item.steps || '').split('\n').map(s => s.trim()).filter(Boolean),
      player, parts, videoVersions: media.versions
    };
  }

  function get(id) {
    return byId.get(id) || (/^\d+$/.test(id) ? byId.get('kit-' + id) : undefined);
  }

  function publicData(language) {
    if (locales.has(language)) return locales.get(language);
    const entries = published.map(row => {
      const item = view(row, language);
      const itemEn = row.translations?.en || {};
      const optionIds = new Set(row.optionIds.flatMap(id => [id, options.get(id)?.parentId].filter(Boolean)));
      return { row, item, optionIds, search: fold([
        item.title, item.description, row.title, row.description, row.keywords, row.tags, itemEn.title, itemEn.description, itemEn.keywords, itemEn.tags,
        ...item.options.map(option => option.label), ...item.kits.map(kit => kit.name)
      ].join(' ')) };
    });
    const date = entry => new Date(entry.row.publishedAt || entry.row.createdAt).getTime() || 0;
    const newest = entries.slice().sort((a, b) => date(b) - date(a) || a.row.position - b.row.position);
    const configOptions = optionRows.filter(option => !option.parentId).map(option => {
      const { id, kind, label, parentId } = catalog(option, language);
      return { id, kind, label, parentId };
    });
    const kitOptions = [...new Map(entries.flatMap(({ item }) => item.kits.map(kit => [kit.id, kit]))).values()]
      .map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, language));
    const data = {
      entries, date, featured: newest.filter(entry => entry.item.featured).slice(0, 3).map(entry => entry.item),
      recent: newest.filter(entry => date(entry) > 0).slice(0, 3).map(entry => entry.item), options: configOptions, kits: kitOptions
    };
    locales.set(language, data);
    return data;
  }

  function list(query, language) {
    const data = publicData(language);
    const search = typeof query.q === 'string' ? fold(query.q.slice(0, 180)).trim().split(/\s+/).filter(Boolean) : [];
    const selected = ['technique', 'difficulty', 'audience', 'category', 'subcategory'].filter(key => typeof query[key] === 'string' && query[key]);
    const kit = typeof query.kit === 'string' ? query.kit : '';
    const bound = value => typeof value === 'string' && /^\d{1,5}$/.test(value) ? Math.min(Number(value), 8640) * 60 : null;
    const min = bound(query.min), max = bound(query.max);
    const matches = data.entries.filter(({ item, optionIds, search: haystack }) =>
      search.every(word => haystack.includes(word)) &&
      selected.every(key => options.get(query[key])?.kind === (key === 'subcategory' ? 'category' : key) && optionIds.has(query[key])) &&
      (!VIDEO_LANGUAGES.includes(query.videoLanguage) || item.videoLanguages.includes(query.videoLanguage)) &&
      (!kit || item.kits.some(link => link.id === kit)) &&
      (min === null || (item.durationSeconds !== null && item.durationSeconds >= min)) &&
      (max === null || (item.durationSeconds !== null && item.durationSeconds <= max)));
    const collator = new Intl.Collator(language, { sensitivity: 'base', numeric: true });
    const alphabetical = (a, b) => collator.compare(a.item.title, b.item.title) || a.item.id.localeCompare(b.item.id);
    const position = (a, b) => a.row.position - b.row.position || alphabetical(a, b);
    const sorters = {
      oldest: (a, b) => (data.date(a) || Infinity) - (data.date(b) || Infinity) || position(a, b),
      alphabetical, featured: position,
      newest: (a, b) => data.date(b) - data.date(a) || position(a, b)
    };
    matches.sort(Object.hasOwn(sorters, query.sort) ? sorters[query.sort] : sorters.newest);
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    const page = Math.min(pages, /^\d{1,8}$/.test(query.page) ? Math.max(1, Number(query.page)) : 1);
    return {
      items: matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(entry => entry.item),
      total: matches.length, page, pages
    };
  }

  function publicDetail(id, language) {
    const row = get(id);
    if (row?.status !== 'published') return null;
    const at = ordered.indexOf(row);
    const options = new Set(row.optionIds);
    const kits = new Set(row.kitIds);
    const related = ordered.filter(candidate => candidate !== row).map(candidate => ({
      candidate, score: candidate.kitIds.filter(id => kits.has(id)).length * 3 + candidate.optionIds.filter(id => options.has(id)).length
    })).sort((a, b) => b.score - a.score).slice(0, 3).map(({ candidate }) => view(candidate, language));
    const link = next => next ? { id: next.id, title: catalog(next, language).title } : null;
    return { ...detail(row, language), related, previous: link(ordered[at - 1]), next: link(ordered[at + 1]) };
  }

  function browse(query, language) {
    const { options, kits, featured, recent } = publicData(language);
    return { ...list(query, language), ...(!query.resultsOnly && { options, kits, featured, recent }) };
  }

  return {
    rows, get, detail, browse, publicDetail, config,
    publishedPaths: published.map(row => ['/tutorials/' + row.id, /^\d{4}-\d{2}-\d{2}/.test(row.updatedAt || '') ? row.updatedAt.slice(0, 10) : ''])
  };
}

function suppressLegacyPlayback(kit, db) {
  const managed = db.tutorials?.some(row => row.legacyKitId === String(kit.id) && row.status !== 'published');
  if (!managed && !db.removedLegacyTutorials?.includes(String(kit.id))) return kit;
  const { videoUrl, videoTitle, ...rest } = kit;
  if (rest.translations?.en) {
    const { videoUrl, videoTitle, ...en } = rest.translations.en;
    rest.translations = { ...rest.translations, en };
  }
  return rest;
}

module.exports = {
  ensureState, makeIndex, readOption, readTutorial, TutorialError, suppressLegacyPlayback, thumbnail
};
