'use strict';

const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const express = require('express');
const { createPool, migrate } = require('../db/postgres');
const { admin, seedWebsite, seedSales, configureReview, enableCustomerReview } = require('./crm-review.cjs');

const week = 7 * 24 * 60 * 60 * 1000;
const accessCookie = '__Host-arty-staging';
const accessPath = '/__staging/access';
const hash = value => createHash('sha256').update(value).digest();

function options(env) {
  const origin = new URL(env.RENDER_EXTERNAL_URL);
  const url = new URL(env.ARTY_STAGING_DATABASE_URL);
  const name = url.pathname.slice(1);
  const port = Number(env.PORT);
  if (env.RENDER !== 'true' || env.RENDER_GIT_BRANCH !== 'feature/arty-crm-standalone' ||
      !/^arty-crm-staging(?:-[a-z0-9]+)*\.onrender\.com$/.test(origin.hostname) ||
      origin.href !== 'https://' + origin.hostname + '/' || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Use the dedicated Render CRM staging web service.');
  }
  if (url.protocol !== 'postgresql:' || !/^dpg-[a-z0-9]+-a$/.test(url.hostname) ||
      !/^arty_crm_staging(?:_[a-z0-9]+)?$/.test(name) || !url.username || !url.password || url.search || url.hash) {
    throw new Error('Use the dedicated internal Render staging database.');
  }
  const accessKey = env.ARTY_STAGING_ACCESS_KEY || '';
  const password = env.ARTY_STAGING_REVIEW_PASSWORD || '';
  const customerPassword = env.ARTY_STAGING_CUSTOMER_PASSWORD || '';
  if (accessKey.length < 32 || password.length < 32 || accessKey === password ||
      (customerPassword&&(customerPassword.length<32||customerPassword===password||customerPassword===accessKey))) {
    throw new Error('Configure distinct generated secrets for staging access and the reviewer login.');
  }
  return { origin: origin.origin, url, name, port, accessKey, password, customerPassword };
}

function accessGate(origin, secret, expiresAt) {
  const app = express();
  app.disable('x-powered-by');
  const host = new URL(origin).host;
  const expectedKey = hash(secret);
  const session = createHmac('sha256', secret).update(origin + '/' + expiresAt).digest('hex');
  const expectedSession = hash(session);
  app.use((req,res,next) => {
    const writeHead = res.writeHead;
    res.writeHead = function (...args) {
      this.setHeader('Cache-Control','private, no-store');
      this.setHeader('X-Robots-Tag','noindex, nofollow');
      return writeHead.apply(this,args);
    };
    res.set({'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
    if (req.get('host') !== host) return res.sendStatus(404);
    return next();
  });
  app.get('/__staging/health', (_req,res) => res.sendStatus(204));
  app.use((_req,res,next) => Date.now() < expiresAt ? next() : res.status(410).send('This staging review has ended.'));
  function accessForm(res, status=200, message='') {
    // Native form submissions need the same-origin Origin header for the POST check.
    res.set('Referrer-Policy','same-origin');
    res.set('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.status(status).type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" ' +
      'content="width=device-width, initial-scale=1"><title>Arty CRM review</title><main><h1>Arty CRM review</h1>' +
      (message ? '<p role="alert">'+message+'</p>' : '') +
      '<form method="post" action="' + accessPath + '"><label>Staging access key ' +
      '<input name="key" type="password" autocomplete="current-password" required maxlength="128"></label> ' +
      '<button>Open staging</button></form></main></html>');
  }
  app.get(accessPath, (_req,res) => accessForm(res));
  app.post(accessPath, express.urlencoded({ extended:false,limit:'1kb',parameterLimit:2 }), (req,res) => {
    if (req.get('origin') !== origin) {
      return accessForm(res,403,'Open the staging link directly, then try again.');
    }
    if (typeof req.body?.key !== 'string' || !timingSafeEqual(hash(req.body.key),expectedKey)) {
      return accessForm(res,403,'That access key was not accepted. Copy the staging access key from Render and try again.');
    }
    res.cookie(accessCookie,session,{httpOnly:true,secure:true,sameSite:'lax',path:'/',expires:new Date(expiresAt)});
    return res.redirect(303,'/');
  });
  app.use((req,res,next) => {
    const supplied = (req.get('cookie') || '').match(/(?:^|;\s*)__Host-arty-staging=([a-f0-9]{64})(?:;|$)/)?.[1] || '';
    if (timingSafeEqual(hash(supplied),expectedSession)) return next();
    if (req.method === 'GET' && req.accepts('html') && !req.path.startsWith('/api/')) return res.redirect(303,accessPath);
    return res.sendStatus(401);
  });
  return app;
}

async function prepareDatabase(config, existing) {
  const pool = createPool(config.url.href);
  try {
    const {rows:[state]} = await pool.query(
      "SELECT current_database() AS name, to_regclass('arty_crm.sales_record') IS NOT NULL AS seeded_schema, " +
      "EXISTS(SELECT 1 FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')) AS populated");
    if (state.name !== config.name || (existing ? !state.seeded_schema : state.populated)) {
      throw new Error('Staging PostgreSQL and website data must both be fresh or both belong to this review.');
    }
    await migrate(pool);
  } finally {
    await pool.end();
  }
}

async function listen(app,port,host) {
  return new Promise((resolve,reject)=>{
    const listener = app.listen(port,host,()=>resolve(listener));
    listener.once('error',reject);
  });
}

async function start(config, dataDir) {
  const marker = join(dataDir,'review.json');
  const website = join(dataDir,'db.json');
  const existing = existsSync(marker);
  const end = existing ? JSON.parse(readFileSync(marker,'utf8')).expiresAt : Date.now()+week;
  if (!Number.isSafeInteger(end) || existing !== existsSync(website)) {
    throw new Error('Staging data is incomplete. Use a fresh staging disk and database.');
  }
  await prepareDatabase(config,existing);
  if (!existing) {
    mkdirSync(dataDir,{recursive:true,mode:0o700});
    seedWebsite(dataDir,config.password);
  }
  configureReview(dataDir,config);
  process.env.ARTY_COMMS_MODE='off';
  const server = require('../server');
  try {
    if (!existing) {
      const bootstrap = express();
      bootstrap.use((req,res,next)=>{
        req.headers.host = new URL(config.origin).host;
        req.headers['x-forwarded-proto'] = 'https';
        next();
      });
      bootstrap.use(server.app);
      const internal = await listen(bootstrap,0,'127.0.0.1');
      try {
        await seedSales(config.origin,admin,config.password,server,'http://127.0.0.1:'+internal.address().port);
        writeFileSync(marker,JSON.stringify({expiresAt:end}),{flag:'wx',mode:0o600});
      } finally {
        await new Promise(resolve=>internal.close(resolve));
      }
    }
    if (config.customerPassword) enableCustomerReview(server,config.customerPassword);
    const staging = accessGate(config.origin,config.accessKey,end);
    staging.use(server.app);
    const listener = await listen(staging,config.port,'0.0.0.0');
    const close = () => listener.close(()=>server.app.locals.closeCrmSales?.());
    process.once('SIGTERM',close);
    process.once('SIGINT',close);
    console.log('Arty CRM staging started. Review access ends '+new Date(end).toISOString()+'.');
    return listener;
  } catch(error) {
    await server.app.locals.closeCrmSales?.();
    throw error;
  }
}

if (require.main === module) {
  Promise.resolve().then(()=>start(options(process.env),'/var/data/arty-crm-staging')).catch(error=>{
    console.error(error.message);
    process.exitCode=1;
  });
}
module.exports = { accessGate, options, start };
