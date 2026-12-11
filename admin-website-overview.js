'use strict';
function localDate(now){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const fields=Object.fromEntries(parts.map(part=>[part.type,part.value]));
  return fields.year+'-'+fields.month+'-'+fields.day;
}
const rows=value=>Array.isArray(value)?value:[];
function buildOverview(db,enrich,isActive,now=new Date()){
  const kits=rows(db.kits).map(enrich);
  const alerts=kits.filter(kit=>kit.isLowStock||kit.inStock===false);
  const events=rows(db.events).filter(event=>/^\d{4}-\d{2}-\d{2}$/.test(event.date||'')&&event.date>=localDate(now)&&!['cancelled','canceled','annulée','archived'].includes(String(event.status||'').toLowerCase())).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.time||'').localeCompare(String(b.time||'')));
  // No customer, order, private request, attendee or financial data.
  return {catalogCount:kits.length,stockAlertCount:alerts.length,scheduledEvents:events.length,promotionCount:rows(db.discounts).filter(row=>isActive(row)).length,
    stockAlerts:alerts.slice(0,6).map(kit=>({id:kit.id,name:String(kit.name||''),nameEn:String(kit.translations?.en?.name||''),out:kit.inStock===false})),
    upcoming:events.slice(0,5).map(event=>({id:event.id,title:String(event.title||''),titleEn:String(event.translations?.en?.title||''),date:event.date,time:String(event.time||''),status:String(event.status||'published')}))};
}
module.exports={buildOverview,localDate};
