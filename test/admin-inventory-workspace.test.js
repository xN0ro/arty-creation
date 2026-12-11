'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const inv=require('../admin-inventory-workspace');
test('inventory projects only operational stock fields',()=>{
 const rows=inv.projectInventory({kits:[{id:1,name:'Kit',stockQty:3,inStock:true,lowStockThreshold:3,isLowStock:true,secret:'hidden'}]},kit=>kit);
 assert.equal(rows[0].stockQty,3);assert.equal(rows[0].low,true);assert.doesNotMatch(JSON.stringify(rows),/secret|hidden/);
});
test('history shows actual before/after delta without customer or order identifiers',()=>{
 const history=inv.projectHistory({inventoryMovements:[{id:1,kitId:4,quantity:-9,before:3,after:0,reason:'Stock correction',orderId:'private-order',createdAt:'2026-12-11'}]},4);
 assert.equal(history[0].quantity,-3);assert.doesNotMatch(JSON.stringify(history),/private-order/);
});
test('stock adjustments require current state, integer quantity and reason',()=>{
 const kit={updatedAt:'version',inStock:true},body={expectedStock:7,expectedUpdatedAt:'version',expectedManualAvailable:true,mode:'adjust',quantity:-2,reason:'count'};
 assert.deepEqual(inv.validateAdjustment(kit,7,body),{});
 assert.equal(inv.validateAdjustment(kit,8,body).status,409);
 assert.equal(inv.validateAdjustment(kit,7,{...body,quantity:-8}).status,400);
 assert.equal(inv.validateAdjustment(kit,7,{...body,quantity:1.5}).status,400);
 assert.equal(inv.validateAdjustment(kit,7,{...body,reason:''}).status,400);
 assert.equal(inv.validateAdjustment(kit,null,{...body,expectedStock:null}).status,400);
 assert.deepEqual(inv.validateAdjustment(kit,null,{...body,expectedStock:null,mode:'set',quantity:5}),{});
});
