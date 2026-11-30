'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const MAX_INPUT_PIXELS = 40_000_000;
const MAX_DIMENSION = 1800;
const WEBP_QUALITY = 82;
const ARTWORK_WIDTHS = new Set(['240', '400', '640', '960']);
const pending = new Map();
const notWorthOptimizing = new Set();

function isSupportedImageName(filename) {
  return /\.(?:jpe?g|png|webp|avif)$/i.test(String(filename || ''));
}

function optimizedFilePath(sourcePath) {
  const ext = path.extname(sourcePath);
  return sourcePath.slice(0, Math.max(0, sourcePath.length - ext.length)) + '.optimized.webp';
}

function artworkWidth(req) {
  const value = req.query?.art;
  return ARTWORK_WIDTHS.has(value) ? Number(value) : 0;
}

function artworkFilePath(sourcePath, width) {
  return sourcePath + '.art-' + width + '.webp';
}

function acceptsWebp(req) {
  const accepted = String(req.headers?.accept || '');
  return accepted.includes('image/webp') || accepted === '*/*';
}

function responsiveArtworkPath(req, sourcePath) {
  const width = artworkWidth(req);
  return width && acceptsWebp(req) ? artworkFilePath(sourcePath, width) : '';
}

async function optimizeImageBuffer(buffer, options = {}) {
  return sharp(buffer, { limitInputPixels: options.limitInputPixels || MAX_INPUT_PIXELS })
    .rotate()
    .resize({
      width: options.maxDimension || MAX_DIMENSION,
      height: options.maxDimension || MAX_DIMENSION,
      fit: 'inside',
      withoutEnlargement: true
    })
    .webp({ quality: options.quality || WEBP_QUALITY, effort: 4, smartSubsample: true })
    .toBuffer();
}

async function ensureOptimizedFile(sourcePath, width = 0) {
  const destination = width ? artworkFilePath(sourcePath, width) : optimizedFilePath(sourcePath);
  if (notWorthOptimizing.has(destination)) return '';

  try {
    const [sourceStat, destinationStat] = await Promise.all([
      fs.promises.stat(sourcePath),
      fs.promises.stat(destination).catch(() => null)
    ]);
    if (!sourceStat.isFile()) return '';
    if (destinationStat?.isFile() && destinationStat.size < sourceStat.size) return destination;
    if (!width && sourceStat.size < 180 * 1024) {
      notWorthOptimizing.add(destination);
      return '';
    }
  } catch {
    return '';
  }

  if (pending.has(destination)) return pending.get(destination);

  const task = (async () => {
    const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
    try {
      await sharp(sourcePath, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize({ width: width || MAX_DIMENSION, height: width ? undefined : MAX_DIMENSION, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: width ? 80 : WEBP_QUALITY, effort: width ? 3 : 4, smartSubsample: true })
        .toFile(temporary);

      const [sourceStat, optimizedStat] = await Promise.all([fs.promises.stat(sourcePath), fs.promises.stat(temporary)]);
      // Only keep a derivative when it saves a meaningful amount of bandwidth.
      if (optimizedStat.size >= sourceStat.size * 0.92) {
        await fs.promises.unlink(temporary).catch(() => {});
        notWorthOptimizing.add(destination);
        return '';
      }

      await fs.promises.rename(temporary, destination);
      return destination;
    } catch (error) {
      await fs.promises.unlink(temporary).catch(() => {});
      notWorthOptimizing.add(destination);
      console.warn('ARTY image optimization skipped:', path.basename(sourcePath), error.message);
      return '';
    } finally {
      pending.delete(destination);
    }
  })();

  pending.set(destination, task);
  return task;
}

function createOptimizedUploadMiddleware({
  directory,
  responsiveArtwork = false,
  cacheControl = 'public, max-age=31536000, immutable'
} = {}) {
  return async function optimizedUpload(req, res, next) {
    if (!['GET', 'HEAD'].includes(String(req.method || 'GET').toUpperCase())) return next();
    if (!acceptsWebp(req)) return next();

    let filename = '';
    try { filename = decodeURIComponent(String(req.path || '')).replace(/^\/+/, ''); } catch { return next(); }
    if (!filename || filename.includes('/') || filename.includes('\\') || !isSupportedImageName(filename) || /\.(?:optimized|art-\d+)\.webp$/i.test(filename)) return next();

    const sourcePath = path.join(directory, filename);
    const width = responsiveArtwork ? artworkWidth(req) : 0;
    const optimized = (width && await ensureOptimizedFile(sourcePath, width)) || await ensureOptimizedFile(sourcePath);
    if (!optimized) return next();

    res.set('Vary', 'Accept');
    res.type('image/webp');
    res.set('Cache-Control', cacheControl);
    return res.sendFile(optimized, { cacheControl: false });
  };
}

module.exports = {
  optimizeImageBuffer,
  ensureOptimizedFile,
  createOptimizedUploadMiddleware,
  responsiveArtworkPath,
  optimizedFilePath,
  isSupportedImageName
};
