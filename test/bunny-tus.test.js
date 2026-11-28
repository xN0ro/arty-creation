'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const script = fs.readFileSync(path.join(__dirname, '../public/bunny-tus.js'), 'utf8');
const endpoint = 'https://video.bunnycdn.com/tusupload';
const location = endpoint + '/synthetic-upload';
const auth = { endpoint, libraryId: '100', id: 'synthetic', signature: 'synthetic-value', expiresAt: 1800000000 };
const fileOf = (name, text) => Object.assign(new Blob([text], { type: 'video/mp4' }), { name });

function browser(handle) {
  const window = {};
  class StubRequest {
    constructor() {
      this.headers = {};
      this.upload = {};
    }
    open(method, url) { Object.assign(this, { method, url }); }
    setRequestHeader(name, value) { this.headers[name] = value; }
    getResponseHeader(name) { return this.responseHeaders[name] ?? null; }
    send(body) {
      this.body = body;
      queueMicrotask(() => handle(this));
    }
    respond(status, headers = {}) {
      this.status = status;
      this.responseHeaders = headers;
      this.onload();
      this.onloadend();
    }
    abort() {
      this.onabort();
      this.onloadend();
    }
  }
  vm.runInNewContext(script, { window, XMLHttpRequest: StubRequest, URL, TextEncoder, btoa, DOMException, crypto: webcrypto,
    setTimeout: callback => setTimeout(callback, 0), clearTimeout });
  return window.ArtyBunnyTus;
}

test('fingerprints identify the same file contents after renaming', async () => {
  const app = browser(() => assert.fail('Fingerprinting must not transmit any file bytes'));
  const options = { signal: new AbortController().signal, progress() {} };
  const initial = await app.fingerprint(fileOf('first.mp4', 'video bytes'), options);
  assert.match(initial, /^[a-f0-9]{64}$/);
  assert.equal(initial, await app.fingerprint(fileOf('renamed.mp4', 'video bytes'), options));
  assert.notEqual(initial, await app.fingerprint(fileOf('first.mp4', 'other bytes'), options));
});

test('TUS retries from the confirmed offset after an ambiguous PATCH response', async () => {
  const bytes = fileOf('Tutorial.mp4', '0123456789');
  const trace = [];
  let first = true;
  const app = browser(req => {
    trace.push([req.method, req.url, req.headers['Upload-Offset'], req.body?.size]);
    assert.equal(req.headers.AuthorizationSignature, auth.signature);
    if (req.method === 'POST') {
      assert.equal(req.headers['Upload-Length'], '10');
      req.respond(201, { Location: '/tusupload/synthetic-upload' });
    } else if (req.method === 'HEAD') req.respond(200, { 'Upload-Offset': '4', 'Upload-Length': '10' });
    else if (first) { first = false; req.respond(503); }
    else req.respond(204, { 'Upload-Offset': '10' });
  });
  const saved = [], progress = [];
  await app.transfer(bytes, auth, {
    signal: new AbortController().signal, progress: value => progress.push(value), retrying() {},
    remember: value => saved.push(value)
  });
  assert.deepEqual(saved, [location]);
  assert.deepEqual(trace, [
    ['POST', endpoint, undefined, undefined], ['PATCH', location, '0', 10],
    ['HEAD', location, undefined, undefined], ['PATCH', location, '4', 6]
  ]);
  assert.equal(progress.at(-1), 1);
});

test('TUS cancellation stops the transfer and preserves the resume location', async () => {
  const controller = new AbortController();
  const saved = [];
  const app = browser(req => {
    if (req.method === 'POST') return req.respond(201, { Location: location });
    controller.abort();
  });
  await assert.rejects(app.transfer(fileOf('tutorial.mp4', '123'), auth, {
    signal: controller.signal, progress() {}, retrying() {}, remember: value => saved.push(value)
  }), error => error.name === 'AbortError');
  assert.deepEqual(saved, [location]);
});

test('the TUS client rejects a create response that points outside Bunny', async () => {
  let count = 0;
  const app = browser(req => {
    count++;
    assert.equal(req.url, endpoint);
    req.respond(201, { Location: 'https://example.test/tusupload/elsewhere' });
  });
  await assert.rejects(app.transfer(fileOf('tutorial.mp4', '123'), auth, {
    signal: new AbortController().signal, progress() {}, retrying() {}, remember() {}
  }), /Unexpected Bunny upload location/);
  assert.equal(count, 1);
});
