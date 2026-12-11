'use strict';
const clean=(value,max=200)=>String(value??'').slice(0,max);
function projectInventory(db,enrich){
  return (db.kits||[]).map(raw=>{
    const kit=enrich(raw);
    const stock=kit.stockQty==null?null:Number(kit.stockQty);
    return {id:kit.id,name:clean(kit.name),nameEn:clean(kit.translations?.en?.name),stockQty:stock,threshold:Number(kit.lowStockThreshold)||0,
      available:kit.inStock!==false,manualAvailable:raw.inStock!==false,low:kit.isLowStock===true,
      listed:raw.visible!==false&&raw.active!==false&&raw.enabled!==false&&!raw.archivedAt&&!raw.deletedAt,
      updatedAt:clean(raw.updatedAt,64)};
  });
}
function projectHistory(db,id){
  return (db.inventoryMovements||[]).filter(row=>String(row.kitId)===String(id)).slice().sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).slice(0,100).map(row=>({
    id:clean(row.id,80),type:clean(row.type,40),before:row.before??null,after:row.after??null,
    quantity:Number.isFinite(Number(row.before))&&Number.isFinite(Number(row.after))&&row.before!=null&&row.after!=null?Number(row.after)-Number(row.before):Number(row.quantity)||0,
    reason:clean(row.reason,300),at:clean(row.createdAt,64),by:clean(row.by,200)
  }));
}
function validateAdjustment(kit,stock,body){
  const fail=(status,error)=>({status,error});
  if(body.expectedStock!==stock||body.expectedUpdatedAt!==String(kit.updatedAt||'')||body.expectedManualAvailable!==(kit.inStock!==false))return fail(409,'Inventory changed. Reload before adjusting.');
  if(!['set','adjust'].includes(body.mode)||typeof body.quantity!=='number'||!Number.isSafeInteger(body.quantity)||Math.abs(body.quantity)>1000000)return fail(400,'Enter a valid whole-number quantity.');
  if(typeof body.reason!=='string'||!body.reason.trim()||body.reason.length>300)return fail(400,'A stock adjustment reason is required.');
  if(stock===null&&body.mode!=='set')return fail(400,'Set an initial tracked quantity first.');
  const after=body.mode==='set'?body.quantity:stock+body.quantity;
  if(after<0||after>1000000||body.mode==='adjust'&&body.quantity===0)return fail(400,'Resulting stock must be between 0 and 1,000,000.');
  return {};
}
module.exports={projectInventory,projectHistory,validateAdjustment};
