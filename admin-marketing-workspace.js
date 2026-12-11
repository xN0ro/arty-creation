'use strict';
const {normalizeMarketingConfig}=require('./marketing-core');
const pageKinds=['products','events','collections'];
function patchMarketing(current,input){
  const next=normalizeMarketingConfig(current);
  if(input.scope==='tracking'){
    if(!input.analytics||!input.verification)throw Error('Tracking settings required');
    next.analytics=input.analytics;next.verification=input.verification;
  }else if(input.scope==='seo'){
    for(const key of ['siteUrl','defaultTitle','defaultDescription','defaultSocialImage']){
      if(typeof input[key]!=='string')throw Error('SEO settings required');
      next[key]=input[key];
    }
    if(!Array.isArray(input.pageUpdates)||input.pageUpdates.length>3000)throw Error('Invalid page updates');
    for(const row of input.pageUpdates){
      if(!row||!pageKinds.includes(row.kind)||!/^\d{1,16}$/.test(String(row.id))||!row.value||typeof row.value!=='object'||Array.isArray(row.value))throw Error('Invalid page override');
      const clean=Object.fromEntries(['slug','title','description','image'].map(key=>[key,String(row.value[key]??'')]));
      if(Object.values(clean).some(value=>value.trim()))next.pages[row.kind][String(row.id)]=clean;
      else delete next.pages[row.kind][String(row.id)];
    }
  }else throw Error('Unknown marketing scope');
  return normalizeMarketingConfig(next);
}
function campaignAttribution(orders){
  const rows=new Map();
  for(const order of orders||[]){
    if(order.isTest||order.paymentStatus!=='paid'||order.refundStatus==='refunded'||['annulée','remboursée'].includes(order.status))continue;
    const touch=order.marketingAttribution?.lastTouch||order.marketingAttribution?.firstTouch;
    if(!touch)continue;
    const source=String(touch.source||'direct').slice(0,80),campaign=String(touch.campaign||'').slice(0,120);
    const key=JSON.stringify([source,campaign]);const row=rows.get(key)||{source,campaign,orders:0,attributedRevenue:0};
    row.orders++;row.attributedRevenue+=Math.max(0,(Number(order.total)||0)-(Number(order.refundedTotal)||0));rows.set(key,row);
  }
  return [...rows.values()].sort((a,b)=>b.orders-a.orders||b.attributedRevenue-a.attributedRevenue).slice(0,20).map(row=>({...row,attributedRevenue:Math.round(row.attributedRevenue*100)/100}));
}
module.exports={patchMarketing,campaignAttribution};
