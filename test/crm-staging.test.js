'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { accessGate } = require('../scripts/crm-staging.cjs');

test('staging sign-in supports native form posts and retains the origin and key checks', async () => {
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + listener.address().port;
  const key = 'staging-fixture-key-for-test-only';
  const app = accessGate(origin, key, Date.now() + 60000);
  app.get('/', (_req, res) => res.send('Protected review'));
  listener.on('request', app);
  const path = origin + '/__staging/access';
  const submit = (from, value) => fetch(path, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: from },
    body: new URLSearchParams({ key: value }),
  });

  try {
    const form = await fetch(path);
    assert.equal(form.headers.get('referrer-policy'), 'same-origin');
    assert.equal((await submit('null', key)).status, 403);
    const incorrect = await submit(origin, 'incorrect');
    assert.equal(incorrect.status, 403);
    assert.equal(incorrect.headers.get('referrer-policy'), 'same-origin');
    const retry = await incorrect.text();
    assert.match(retry, /role="alert"/);
    assert.match(retry, /<form method="post"/);
    assert.equal((await fetch(origin, { redirect:'manual' })).status, 303);

    const accepted = await submit(origin, key);
    assert.equal(accepted.status, 303);
    const cookie = accepted.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; Secure; SameSite=Lax/);
    const review = await fetch(origin, { headers:{ Cookie:cookie.split(';')[0] } });
    assert.equal(await review.text(), 'Protected review');
    assert.equal(review.headers.get('referrer-policy'), 'no-referrer');
  } finally {
    await new Promise(resolve => listener.close(resolve));
  }
});
