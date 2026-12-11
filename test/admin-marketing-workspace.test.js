'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {patchMarketing,campaignAttribution}=require('../admin-marketing-workspace');
const {panelFor}=require('../public/admin-content-workspace');
test('SEO patch preserves analytics, consent and omitted page overrides',()=>{
 const initial={siteUrl:'https://example.com',analytics:{ga4:{enabled:true,measurementId:'G-TEST'}},consent:{enabled:true},pages:{events:{1:{title:'Historical event'}},products:{2:{title:'Old'}}}};
 const result=patchMarketing(initial,{scope:'seo',siteUrl:'https://example.com',defaultTitle:'Updated',defaultDescription:'Description',defaultSocialImage:'/image.png',pageUpdates:[{kind:'products',id:'2',value:{title:'New'}}]});
 assert.equal(result.analytics.ga4.measurementId,'G-TEST');assert.equal(result.pages.events[1].title,'Historical event');assert.equal(result.pages.products[2].title,'New');assert.equal(result.consent.enabled,true);
});
test('tracking patch preserves SEO and cannot overwrite consent',()=>{
 const result=patchMarketing({defaultTitle:'Original',consent:{analyticsDefault:false},pages:{products:{1:{title:'Existing'}}}},{scope:'tracking',analytics:{meta:{enabled:true,pixelId:'123456'}},verification:{google:'token'},consent:{analyticsDefault:true}});
 assert.equal(result.defaultTitle,'Original');assert.equal(result.pages.products[1].title,'Existing');assert.equal(result.consent.analyticsDefault,false);assert.equal(result.analytics.meta.enabled,true);
 assert.throws(()=>patchMarketing({}, {scope:'unknown'}));
 assert.throws(()=>patchMarketing({}, {scope:'seo',siteUrl:'x',defaultTitle:'x',defaultDescription:'x',defaultSocialImage:'x',pageUpdates:[{kind:'products',id:'__proto__',value:{title:'bad'}}]}));
});
test('attribution is aggregate only and excludes tests and refunds',()=>{
 const order={paymentStatus:'paid',total:25,customer:{email:'private@example.invalid'},marketingAttribution:{lastTouch:{source:'facebook',campaign:'brunch'}}};
 const rows=campaignAttribution([order,{...order,isTest:true},{...order,refundStatus:'refunded'},{...order,total:35}]);
 assert.deepEqual(rows,[{source:'facebook',campaign:'brunch',orders:2,attributedRevenue:60}]);assert.equal(JSON.stringify(rows).includes('private@example.invalid'),false);
});
test('shared workspace keys resolve to canonical panels',()=>{
 assert.equal(panelFor('seo'),'adminMarketingPanel');assert.equal(panelFor('tracking'),'adminMarketingPanel');assert.equal(panelFor('emailCampaigns'),'adminReviewsPanel');assert.equal(panelFor('featured'),'adminFeaturedPanel');assert.equal(panelFor('orders'),'');
});
