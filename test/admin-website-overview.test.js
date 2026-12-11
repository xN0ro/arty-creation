'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {buildOverview,localDate}=require('../admin-website-overview');
const nav=require('../public/admin-shell');
test('website overview projects aggregate catalog and public event data without business records',()=>{
 const db={kits:[{id:1,name:'Kit',inStock:false,stockQty:0,secret:'x'},{id:2,name:'Other',inStock:true}],events:[{id:1,title:'Public workshop',date:'2026-12-12',guestEmail:'hidden@example.test'},{id:2,title:'Past',date:'2026-12-09'},{id:3,title:'Cancelled',date:'2026-12-13',status:'cancelled'}],eventRequests:[{name:'Private request'}],orders:[{email:'hidden@example.test'}],users:[{email:'hidden@example.test'}],discounts:[{active:true},{active:false}]};
 const result=buildOverview(db,kit=>kit,row=>row.active,new Date('2026-12-11T15:00:00Z'));
 assert.equal(result.catalogCount,2);assert.equal(result.stockAlertCount,1);assert.equal(result.scheduledEvents,1);assert.equal(result.promotionCount,1);
 assert.deepEqual(result.stockAlerts,[{id:1,name:'Kit',nameEn:'',out:true}]);
 assert.equal(result.upcoming[0].title,'Public workshop');
 assert.doesNotMatch(JSON.stringify(result),/hidden@example|Private request|secret|stockQty/);
 assert.equal(localDate(new Date('2026-12-12T01:00:00Z')),'2026-12-11');
});
test('navigation uses explicit grants and resolves forbidden or invalid deep links to an accessible section',()=>{
 const staff=permissions=>({role:'staff',permissions});
 assert.deepEqual(nav.permitted(staff(['inventory'])).map(group=>group.id),['inventory']);
 assert.equal(nav.resolve(staff(['inventory']),'orders'),'inventory');
 assert.equal(nav.resolve(staff(['leads']),'dashboard'),'');
 assert.equal(nav.canCRM(staff(['leads'])),true);
 assert.equal(nav.canCRM(staff(['inventory'])),false);
 assert.deepEqual(nav.permitted(staff(['support_technical'])).flatMap(group=>group.tabs.map(tab=>tab[0])),[]);
 assert.deepEqual(nav.permitted(staff(['support_technical']),()=>true).flatMap(group=>group.tabs.map(tab=>tab[0])),['support']);
 assert.equal(nav.canCRM(staff(['orders'])),true);
 assert.equal(nav.canCRM(staff(['public_events'])),false);
 assert.equal(nav.permitted({role:'admin'}).length,7);
 assert.equal(nav.resolve({role:'admin'},'commerce'),'commerce');
 assert.equal(nav.resolve({role:'admin'},'studio',key=>key!=='studio'),'dashboard');
 assert.equal(nav.resolve({role:'customer'},'dashboard'),'');
});
