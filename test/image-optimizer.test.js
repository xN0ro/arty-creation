'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { mkdtemp, writeFile, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { get } = require('node:http');
const express = require('express');
const { optimizeImageBuffer, optimizedFilePath, createOptimizedUploadMiddleware, responsiveArtworkPath } = require('../image-optimizer');
const { createUploadBandwidthGuard } = require('../traffic-protection');

test('uploaded images are converted to WebP', async () => {
  const png = await sharp({
    create: {
      width: 4,
      height: 4,
      channels: 4,
      background: { r: 230, g: 120, b: 40, alpha: 1 }
    }
  }).png().toBuffer();

  const result = await optimizeImageBuffer(png);
  assert.equal(result.toString('ascii', 0, 4), 'RIFF');
  assert.equal(result.toString('ascii', 8, 12), 'WEBP');
});

test('optimized filenames are deterministic', () => {
  assert.equal(optimizedFilePath('/tmp/product-1.jpg'), '/tmp/product-1.optimized.webp');
});

test('catalog image responses generate one cached derivative per supported width', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'arty-responsive-art-'));
  const width = 1200, height = 1500;
  const pixels = Buffer.alloc(width * height * 3);
  for (let index = 0; index < pixels.length; index++) pixels[index] = (index * 37 + (index >> 11) * 17) & 255;
  await writeFile(join(directory, 'painting.png'), await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer());
  const app = express();
  app.use('/uploads', createUploadBandwidthGuard({ directory, responsivePath: responsiveArtworkPath }));
  app.use('/uploads', createOptimizedUploadMiddleware({ directory, responsiveArtwork: true }));
  app.use('/uploads', express.static(directory));
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/uploads/painting.png';
  const headers = { Accept: 'image/webp' };
  const derivatives = await Promise.all([fetch(base + '?art=240', { headers }), fetch(base + '?art=240', { headers })]);
  const buffers = await Promise.all(derivatives.map(async response => {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /immutable/);
    assert.match(response.headers.get('vary'), /Accept/);
    return Buffer.from(await response.arrayBuffer());
  }));
  assert.deepEqual(buffers[0], buffers[1]);
  const resized = await sharp(buffers[0]).metadata();
  assert.equal(resized.width, 240);
  assert.equal(resized.height, 300);
  assert.deepEqual((await readdir(directory)).sort(), ['painting.png', 'painting.png.art-240.webp']);
  const etag = derivatives[0].headers.get('etag');
  assert.ok(etag);
  const cached = await new Promise((resolve,reject) => {
    get(base + '?art=240', { headers: { ...headers, 'If-None-Match': etag } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(cached, 304);
  const legacy = await fetch(base + '?art=240', { headers: { Accept: 'image/png' } });
  assert.equal((await sharp(Buffer.from(await legacy.arrayBuffer())).metadata()).width, 1200);
  const unsupported = await fetch(base + '?art=500', { headers });
  assert.equal((await sharp(Buffer.from(await unsupported.arrayBuffer())).metadata()).width, 1200);
  assert(!(await readdir(directory)).some(file => file.includes('art-500')));
});
