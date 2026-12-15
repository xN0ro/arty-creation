/* Convert server-confirmed, live Stripe orders to privacy-safe conversion data. */
(function(root,factory){
  'use strict';
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.ARTYPurchase=api;
})(typeof window!=='undefined'?window:null,function(){
  'use strict';
  function safeId(value){return String(value??'').trim().replace(/[^A-Za-z0-9_-]/g,'').slice(0,100)}
  function amount(value){const n=Number(value);return Number.isFinite(n)&&n>=0?Math.round(n*100)/100:null}
  // Cart item IDs include configuration options; prefer stable underlying catalog IDs.
  function cartQuantityForKit(cart,kitId){
    const id=String(kitId);
    return (Array.isArray(cart)?cart:[]).reduce((sum,item)=>{
      if(!item||item.type==='event-ticket')return sum;
      const itemId=String(item.id??'');
      const catalogId=String(item.customData?.kitId??item.kitId??itemId);
      const matches=catalogId===id||(item.type==='kit'&&itemId.startsWith(`kit-${id}-`));
      return sum+(matches?Math.max(0,Number(item.qty)||0):0);
    },0);
  }
  function cartQuantityForEvent(cart,eventId){
    const id=String(eventId);
    return (Array.isArray(cart)?cart:[]).reduce((sum,item)=>{
      if(item?.type!=='event-ticket')return sum;
      const itemId=String(item.customData?.eventId??item.eventId??String(item.id||'').replace(/^event-ticket-/,''));
      return sum+(itemId===id?Math.max(0,Number(item.qty)||0):0);
    },0);
  }
  function buildPurchasePayload(order){
    if(!order||order.paymentStatus!=='paid'||order.paymentProvider!=='stripe'||
       order.isTest===true||order.paymentEnvironment!=='live'||order.refundStatus==='refunded'||
       order.refundStatus==='refund_pending')return null;
    const orderId=safeId(order.id);
    const total=amount(order.total);
    if(!orderId||orderId!==String(order.id)||total===null||total<=0||!Array.isArray(order.items))return null;
    const entries=[];
    for(const item of order.items){
      if(!item||typeof item!=='object')continue;
      const event=item.type==='event-ticket';
      const raw=event?(item.eventId??item.customData?.eventId??String(item.id||'').replace(/^event-ticket-/,'')):(item.type==='kit'?(item.kitId??item.customData?.kitId??item.id):(item.id??item.kitId));
      const id=safeId(raw);
      if(!id)continue;
      const quantity=Math.floor(Number(item.qty)||0);
      if(!Number.isFinite(quantity)||quantity<1||quantity>10000)continue;
      const price=amount(item.lineTotal!==undefined?Number(item.lineTotal)/quantity:item.price);
      if(price===null)continue;
      entries.push({id:`ARTY-${event?'EVENT':'PRODUCT'}-${id}`,quantity,price,event});
    }
    if(!entries.length)return null;
    const hasEvent=entries.some(item=>item.event),hasKit=entries.some(item=>!item.event);
    return {
      transaction_id:orderId,order_id:orderId,arty_event_id:`arty-purchase-${orderId}`,
      value:total,currency:'CAD',arty_purchase_category:hasEvent&&hasKit?'mixed':hasEvent?'event':'kit',content_category:hasEvent&&hasKit?'mixed':hasEvent?'event':'kit',
      arty_has_event:hasEvent?'yes':'no',arty_has_kit:hasKit?'yes':'no',
      content_ids:[...new Set(entries.map(item=>item.id))],
      contents:entries.map(item=>({id:item.id,quantity:item.quantity,item_price:item.price})),
      num_items:entries.reduce((sum,item)=>sum+item.quantity,0),
      items:entries.map(item=>({item_id:item.id,item_name:item.event?'Event ticket':'Painting kit',item_category:item.event?'event':'kit',price:item.price,quantity:item.quantity}))
    };
  }
  // The live cart contains actual configured prices, not just catalog base prices.
  // Only stable catalog IDs are sent; custom titles and customer information are omitted.
  function cartEntry(item){
    if(!item||typeof item!=='object')return null;
    const event=item.type==='event-ticket';
    if(!event&&item.type!=='kit')return null;
    const fallback=event?String(item.id||'').replace(/^event-ticket-/,''):
      String(item.id||'').match(/^kit-(\d+)-/)?.[1]||String(item.id||'');
    const raw=event?(item.eventId??item.customData?.eventId??fallback):(item.kitId??item.customData?.kitId??fallback);
    if(!/^\d+$/.test(String(raw)))return null;
    const quantity=Math.floor(Number(item.qty));
    const price=amount(item.price);
    if(!Number.isSafeInteger(quantity)||quantity<1||quantity>10000||price===null)return null;
    return {id:'ARTY-'+(event?'EVENT':'PRODUCT')+'-'+raw,quantity,price,event};
  }
  function entriesPayload(entries){
    const valid=entries.filter(Boolean);
    return {
      value:amount(valid.reduce((total,item)=>total+item.quantity*item.price,0)),
      currency:'CAD',content_ids:[...new Set(valid.map(item=>item.id))],
      contents:valid.map(item=>({id:item.id,quantity:item.quantity,item_price:item.price})),
      num_items:valid.reduce((total,item)=>total+item.quantity,0),
      items:valid.map(item=>({item_id:item.id,item_category:item.event?'event':'kit',price:item.price,quantity:item.quantity}))
    };
  }
  function cartPayload(cart){
    return entriesPayload((Array.isArray(cart)?cart:[]).map(cartEntry));
  }
  function addedCartPayload(before,after,kind,id){
    const wanted='ARTY-'+(kind==='event'?'EVENT':'PRODUCT')+'-'+id;
    const quantities=new Map();
    for(const item of Array.isArray(before)?before:[]){
      const entry=cartEntry(item);
      if(entry?.id===wanted){
        const key=String(item.id)+'|'+entry.price;
        quantities.set(key,(quantities.get(key)||0)+entry.quantity);
      }
    }
    const entries=[];
    for(const item of Array.isArray(after)?after:[]){
      const entry=cartEntry(item);
      if(entry?.id!==wanted)continue;
      const key=String(item.id)+'|'+entry.price,previous=quantities.get(key)||0;
      quantities.set(key,Math.max(0,previous-entry.quantity));
      if(entry.quantity>previous)entries.push({...entry,quantity:entry.quantity-previous});
    }
    return entriesPayload(entries);
  }
  function metaPayload(payload){
    const allowedId=id=>/^ARTY-(?:PRODUCT|EVENT)-[A-Za-z0-9_-]{1,100}$/.test(String(id));
    const ids=(Array.isArray(payload.content_ids)?payload.content_ids:[payload.content_id]).filter(allowedId).slice(0,100);
    const contents=(Array.isArray(payload.contents)?payload.contents:[]).filter(item=>allowedId(item?.id)&&Number.isSafeInteger(item.quantity)&&item.quantity>0&&amount(item.item_price)!==null)
      .slice(0,100).map(item=>({id:item.id,quantity:item.quantity,item_price:amount(item.item_price)}));
    const result={currency:'CAD'};
    if(ids.length){result.content_ids=[...new Set(ids)];result.content_type='product';}
    if(contents.length)result.contents=contents;
    if(Number.isFinite(payload.value)&&payload.value>=0)result.value=amount(payload.value);
    const quantity=payload.num_items??payload.quantity;
    if(Number.isSafeInteger(quantity)&&quantity>0)result.num_items=quantity;
    if(['kit','event','mixed','product'].includes(payload.content_category))result.content_category=payload.content_category;
    if(['kit','event','mixed'].includes(payload.arty_purchase_category))result.arty_purchase_category=payload.arty_purchase_category;
    for(const key of ['arty_has_event','arty_has_kit'])if(['yes','no'].includes(payload[key]))result[key]=payload[key];
    if(/^ARTY-[A-Za-z0-9_-]{1,100}$/.test(String(payload.order_id||'')))result.order_id=payload.order_id;
    return result;
  }
  return Object.freeze({buildPurchasePayload,cartQuantityForKit,cartQuantityForEvent,cartPayload,addedCartPayload,metaPayload});
});
