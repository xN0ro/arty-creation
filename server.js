'use strict';

// Render starts this entry point with node server.js.
const commerceCore = require('./commerce-core');
const marketingCore = require('./marketing-core');
// Fail a deployment early if the commerce core ever stops producing the
// expected destination-tax and free-shipping results.
(() => {
  const cfg = commerceCore.DEFAULT_COMMERCE_CONFIG;
  const item = {id:'1',kitId:1,type:'kit',qty:1,price:50,lineTotal:50};
  const qc = commerceCore.calculateCommerceTotals(cfg,[item],50,0,{province:'QC',country:'Canada'});
  const on = commerceCore.calculateCommerceTotals(cfg,[item],50,0,{province:'ON',country:'Canada'});
  const freeItem = {id:'1',kitId:1,type:'kit',qty:1,price:75,lineTotal:75};
  const free = commerceCore.calculateCommerceTotals(cfg,[freeItem],75,0,{province:'QC',country:'Canada'});
  if (qc.total !== 68.97 || qc.shippingTotal !== 9.99 || qc.taxTotal !== 8.98) throw new Error('ARTY commerce sanity check failed for Quebec');
  if (on.total !== 67.79 || on.taxTotal !== 7.8) throw new Error('ARTY commerce sanity check failed for Ontario');
  if (free.shippingTotal !== 0 || free.freeShippingApplied !== true) throw new Error('ARTY commerce sanity check failed for free shipping');
})();

// Marketing URLs and identifiers are deliberately deterministic because ad,
// analytics and catalog platforms must all refer to the same content IDs.
(() => {
  const cfg = marketingCore.normalizeMarketingConfig({siteUrl:'https://creationarty.com'});
  const product = {id:42,name:'Été Méditerranéen'};
  if (marketingCore.entitySlug(cfg,'product',product) !== 'ete-mediterraneen-42') throw new Error('ARTY marketing slug sanity check failed');
  if (marketingCore.contentId('product',42) !== 'ARTY-PRODUCT-42') throw new Error('ARTY marketing content ID sanity check failed');
  if (marketingCore.publicUrl(cfg,'product',product) !== 'https://creationarty.com/products/ete-mediterraneen-42') throw new Error('ARTY marketing URL sanity check failed');
})();

function start() {
  const server = require('./core-server');
  const port = process.env.PORT || 3000;
  const listener = server.app.listen(port, () => console.log(`Arty! server → http://localhost:${port}`));
  server.app.locals.startGallerySync?.(listener);
  server.app.locals.startCrmWorkspaceJobs?.(listener);
  server.app.locals.startCrmAutomationJobs?.(listener);
  server.startPostEventReviews();
  server.startCheckoutReconciliation();
  server.startEventQuoteDelivery();
  return server;
}
if(require.main===module){
  if(process.env.ARTY_CRM_PREPARE_DATABASE==='1'){
    // Never open the new workspace during a preparation deployment. If
    // migration or backup fails, preserve the existing storefront and log
    // an explicit failure. No sales database is opened by this process.
    require('./scripts/crm-prepare-production.cjs').prepare().catch(error=>{
      console.error('CRM production preparation failed; storefront only:',error.code||error.name);
    }).finally(()=>{
      process.env.ARTY_CRM_ENABLED='0';
      process.env.ARTY_CRM_QUOTE_PAYMENTS='0';
      process.env.ARTY_CRM_LIVE_PAYMENTS_APPROVED='0';
      process.env.ARTY_CRM_AUTOMATION_ENABLED='0';
      delete process.env.ARTY_CRM_SALES_DATABASE_URL;
      delete process.env.ARTY_CRM_SALES_DATABASE_NAME;
      start();
    });
  }else start();
}else module.exports=require('./core-server');
