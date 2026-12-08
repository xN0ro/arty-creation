'use strict';

const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const { JSDOM }=require(process.env.ARTY_JSDOM_PATH||'./mobile-commerce/node_modules/jsdom');
const script=name=>fs.readFileSync(path.join(__dirname,'../public',name+'.js'),'utf8');
const tick=()=>new Promise(resolve=>setTimeout(resolve,30));
const opportunity={id:'sample',kind:'opportunity',pipeline:'product',pipelineStage:'qualified',name:'Welcome kits',details:{amountCents:23950},
  owner:{name:'Sam'},archived:false,attachments:[],revision:2};
const product={id:'product',en:'Products and wholesale',fr:'Produits et vente en gros',stages:[{id:'qualified',en:'Qualified',fr:'Qualifié',outcome:'open'}]};
const agreement={id:'partnership',en:'Partnerships',fr:'Partenariats',stages:[{id:'prospecting',en:'Prospecting',fr:'Prospection',outcome:'open'}]};
const button=(w,label)=>[...w.document.querySelectorAll('button')].find(item=>item.textContent===label);
const control=(w,label)=>[...w.document.querySelectorAll('label')].find(item=>item.firstElementChild?.textContent===label)?.querySelector('input,select,textarea');

test('pipeline navigation switches from Kanban to table and opens the quote editor',async()=>{
  const {window:w}=new JSDOM('<main id="page-admin"><nav class="admin-tabs"></nav><div class="admin-pro-container"></div></main>',
    {runScripts:'dangerously',url:'https://quote.example.test'});
  w.currentUser={role:'staff',email:'rep@example.test',permissions:['leads']};
  w.I18n={language:()=> 'en'};
  w.authH=()=>({});
  w.switchAdminTab=()=>{};
  const calls=[];
  w.artyFetch=async(url,options)=>{
    const pathname=new URL(url,w.location.href).pathname.replace('/api/admin/crm/sales','');
    calls.push({pathname,options});
    let data;
    if(pathname==='/pipelines')data={pipelines:[agreement,product],canConfigure:false};
    else if(pathname==='/pipelines/partnership/board')data={records:[],more:false};
    else if(pathname==='/pipelines/product/board')data={records:[opportunity],more:false};
    else if(pathname==='/records/sample')data=opportunity;
    else if(pathname==='/records/sample/quotes')data={quotes:[]};
    else throw new Error('Unexpected route '+url);
    return {ok:true,json:async()=>data};
  };
  try{
    for (const name of ['crm-quote-admin','crm-pipeline']) w.eval(script(name));
    await w.ARTYPipeline.mount(w.document.querySelector('main'));
    button(w,'Products and wholesale').click();
    await tick();
    assert(w.document.querySelector('.crm-pipeline-columns').textContent.includes('Welcome kits'));
    const view=control(w,'View');
    view.value='table';view.dispatchEvent(new w.Event('change'));
    await tick();
    assert(w.document.querySelector('.crm-pipeline-table').textContent.includes('Welcome kits'));
    button(w,'Welcome kits').click();
    await tick();
    button(w,'New quote').click();
    assert(control(w,'Recipient name'));
    assert(control(w,'Unit price (CAD)'));
    assert(control(w,'Shipping override (CAD)'));
    assert(button(w,'Find kits'));
    assert(button(w,'Save draft'));
    assert(calls.some(call=>call.pathname==='/records/sample/quotes'));
  }finally{w.close();}
});

test('French customer review submits one decision with its quote token',async()=>{
  const token='A'.repeat(43);
  const {window:w}=new JSDOM('<main id="customerQuote"></main>',{runScripts:'dangerously',url:'https://quote.example.test/sales-quote.html#'+token});
  const document={language:'fr',title:'Devis de peinture',recipient:'Studio fictif',expiresOn:'2026-12-30',lines:[{
    name:'Trousse',quantity:3,unitCents:1500,lineCents:4500,
  }],subtotalCents:4500,discountCents:0,shippingCents:0,taxLines:[],totalCents:4500};
  let status='issued',decisions=0;
  w.confirm=()=>true;
  w.fetch=async(url,opts)=>{
    assert.equal(opts.headers.Authorization,'Bearer '+token);
    assert(!url.includes(token));
    if(url.endsWith('/decision')){
      assert.deepEqual(JSON.parse(opts.body),{decision:'accepted',name:'Sam Rivera',token:'offer',language:'fr',accepted:true,frenchVersionPresented:true,englishChoice:false});
      status='accepted';decisions++;
    }
    return {ok:true,json:async()=>({id:'sample',revision:1,status,document,offer:{token:'offer'},payment:{state:'none'},payable:false})};
  };
  try{
    w.eval(script('sales-quote'));
    await tick();
    assert.equal(w.document.documentElement.lang,'fr');
    w.document.querySelector('input').value='Sam Rivera';
    w.document.querySelector('input[type=checkbox]').checked=true;
    button(w,'Accepter le devis').click();
    await tick();
    assert.equal(decisions,1);
    assert.equal(w.document.querySelector('.quote-state').textContent,'Accepté');
    assert(!button(w,'Accepter le devis'));
    assert(!button(w,'Continuer vers le paiement sécurisé'));
  }finally{w.close();}
});
