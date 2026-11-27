'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM } = require(process.env.ARTY_JSDOM_PATH || './mobile-commerce/node_modules/jsdom');

const js = name => readFileSync(join(__dirname, '../public', name + '.js'), 'utf8');
const id = '1a7e0000-0000-0000-0000-000000000002';
const companyId = '1a7e0000-0000-0000-0000-000000000001';
const pathPrefix = '/api/admin/crm/sales';
const wait = () => new Promise(resolve => setTimeout(resolve, 20));

function setup(lang) {
  const { window } = new JSDOM('<main id="page-admin"><nav class="admin-tabs"></nav><div class="admin-pro-container"></div></main>',
    { runScripts:'dangerously', url:'https://arty.example.test' });
  window.currentUser = { role:'staff', email:'rep@example.test', permissions:['leads','customers'] };
  window.authH = () => ({ Authorization:'Bearer TEST' });
  window.I18n = { language:() => lang };
  window.switchAdminTab = () => {};
  window.showToast = () => {};
  const calls = [];
  const detail = { id, kind:'lead', name:'Work in progress', details:{ stage:'qualified' }, revision:1, parents:[],
    related:[], history:[], attachments:[], archived:false };
  window.artyFetch = async (url, request) => {
    const method = request.method;
    const parsed = new URL(url, window.location.href);
    calls.push({ path:parsed.pathname, query:parsed.searchParams, method, body:request.body && JSON.parse(request.body) });
    const path = parsed.pathname.replace(pathPrefix, '');
    let data;
    if (path === '/team') data = { canAssign:false, people:[] };
    else if (path === '/records' && method === 'POST') data = detail;
    else if (path === '/records' && parsed.searchParams.get('kind') === 'company') {
      data = { records:[{ id:companyId, name:'Studio', details:{} }], more:false };
    }
    else if (path === '/records') data = { records:[], more:false };
    else if (path === '/records/' + id) data = detail;
    else throw new Error('Unexpected request ' + url);
    return { ok:true, status:200, json:async () => data };
  };
  window.eval(js('crm-sales'));
  window.eval(js('crm-admin'));
  window.ARTYCRM.install();
  return { window, calls };
}

const button = (w, text) => [...w.document.querySelectorAll('#adminCrmSalesPanel button')].find(node => node.textContent === text);
const input = (w, label) => [...w.document.querySelectorAll('#adminCrmSalesPanel label')]
  .find(node => node.firstElementChild?.textContent === label)?.querySelector('input, select, textarea');

test('sales workspace creates a partially known lead with a company link and cent amounts', async () => {
  const { window:w, calls } = setup('en');
  try {
    await w.ARTYCRM.section('sales');
    assert(button(w, 'Sales recordsCompanies & opportunities'));
    button(w, 'Lead').click();
    await wait();
    button(w, 'New record').click();
    input(w, 'Name or working title').value = 'Work in progress';
    input(w, 'Estimated revenue (CAD)').value = '12.34';
    input(w, 'Email').value = '';
    input(w, 'Find company').value = 'Studio';
    button(w, 'Find').click();
    await wait();
    input(w, 'Company').value = companyId;
    const save = button(w, 'Save record');
    save.form.dispatchEvent(new w.Event('submit', { bubbles:true, cancelable:true }));
    await wait();
    const posted = calls.find(call => call.method === 'POST');
    assert.equal(posted.body.kind, 'lead');
    assert.equal(posted.body.name, 'Work in progress');
    assert.equal(posted.body.companyId, companyId);
    assert.equal(posted.body.details.amountCents, 1234);
    assert.equal(posted.body.details.email, '');
    assert(button(w, 'Convert to opportunity'));
    assert(!input(w, 'Assigned salesperson'));
  } finally { w.close(); }
});

test('French sales navigation and consent fields render without replacing the existing CRM panels', async () => {
  const { window:w } = setup('fr');
  try {
    await w.ARTYCRM.section('sales');
    button(w, 'Contact').click();
    await wait();
    button(w, 'Nouveau dossier').click();
    assert(input(w, 'Consentement à la prospection'));
    assert(input(w, 'Ne pas contacter'));
    assert(input(w, 'Date du consentement'));
    assert(w.document.querySelector('#adminCrmLeadsPanel'));
    assert(w.document.querySelector('#adminCrmCustomersPanel'));
  } finally { w.close(); }
});
