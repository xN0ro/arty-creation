'use strict';

const f = require('./crm-sales-fields');
const commerce = require('./commerce-core');
const { clock } = require('./crm-workflow');

const cents = value => Math.round(Number(value || 0) * 100);
const localeName = (kit, lang) => kit.translations?.[lang]?.name || kit.name || '';

function buildSnapshot(db, pipeline, input) {
  f.object(input);
  const language = f.text(input.language,2);
  const title = f.text(input.title,180);
  const recipient = f.text(input.recipient,180);
  const company = f.text(input.company || '',180);
  const email = f.text(input.email || '',240).toLowerCase();
  const expiresOn = f.date(f.text(input.expiresOn,10));
  if (!['en','fr'].includes(language) || !title || !recipient || !expiresOn || expiresOn<clock().slice(0,10) ||
      (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) f.invalid();
  const description = f.text(input.description || '',4000);
  const notes = f.text(input.notes || '',4000);
  const raw = f.object(input.address || {});
  const country = f.text(raw.country || 'Canada',80);
  const address = {
    line1:f.text(raw.line1 || '',180), city:f.text(raw.city || '',100), postal:f.text(raw.postal || '',24),
    province:commerce.normalizeProvince(f.text(raw.province || '',80)), country,
  };
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length>40) f.invalid();
  const lines=input.lines.map(rawLine=>{
    const line=f.object(rawLine), kitId=line.kitId == null ? null : f.number(line.kitId,2147483647);
    const item=kitId===null?null:(db.kits || []).find(kit=>Number(kit.id)===kitId);
    if (kitId!==null && (pipeline!=='product' || !item)) f.invalid();
    const name=f.text(line.name || (item && localeName(item,language)) || '',160);
    const detail=f.text(line.description || '',600);
    const quantity=f.number(line.quantity,5000);
    const price=line.unitCents==null && item ? cents(item.price) : f.number(line.unitCents,99999999);
    if (!name || !quantity || price<0 || price>99999999) f.invalid();
    return { kitId, name, description:detail, quantity, unitCents:price, lineCents:quantity*price };
  });
  const subtotal=lines.reduce((sum,line)=>sum+line.lineCents,0);
  f.number(subtotal,99999999);
  const discount=f.number(input.discountCents ?? 0,subtotal);
  const catalogLines=lines.filter(line=>line.kitId!==null).map(line=>({ kitId:line.kitId, lineTotal:line.lineCents/100 }));
  const needsShipping=Boolean(pipeline==='product' && (catalogLines.length || input.shipCustom===true));
  const shipping=input.shippingCents==null ? (needsShipping ? cents(commerce.calculateShipping(db.commerceConfig,
    catalogLines.length ? catalogLines : [{ type:'kit',lineTotal:subtotal/100 }]).shippingTotal) : 0) : f.number(input.shippingCents,9999999);
  const taxable = subtotal - discount + shipping;
  if (taxable>0 && commerce.isCanada(country) && !address.province) {
    throw new f.SalesError(400,'Choose the Canadian province for this quote.', 'Choisissez la province canadienne pour ce devis.');
  }
  const tax=commerce.calculateTaxes(db.commerceConfig,taxable/100,address);
  const taxLines=tax.taxLines.map(line=>({ code:line.code,rate:line.rate,amountCents:cents(line.amount) }));
  const taxTotal=cents(tax.taxTotal);
  const total=f.number(taxable+taxTotal,99999999);
  return {
    title, recipient, company, email, language, expiresOn, description, notes, address, lines, needsShipping,
    subtotalCents:subtotal, discountCents:discount, shippingCents:shipping, taxTotalCents:taxTotal, taxLines, totalCents:total,
    shippingOverride:input.shippingCents ?? null, shipCustom:input.shipCustom===true,
  };
}

function publicSnapshot(snapshot) {
  const { email, notes, address, needsShipping, shippingOverride, shipCustom, ...publicFields }=snapshot;
  return { ...publicFields, lines:publicFields.lines.map(({ kitId, ...line })=>line) };
}

function validateIssue(db, pipeline, snapshot) {
  if (pipeline==='product' && snapshot.totalCents>=50) {
    if (!snapshot.email) throw new f.SalesError(400,'Enter the recipient email for product checkout.', 'Saisissez le courriel du destinataire pour le paiement.');
    const invalid=commerce.validateShippingAddress(db.commerceConfig,snapshot.address,snapshot.needsShipping);
    if (invalid) throw new f.SalesError(400,'Enter a valid shipping address before sharing.',invalid);
  }
}

function catalog(db, query, language) {
  const search=f.text(query||'',100).toLowerCase();
  return (db.kits||[]).filter(kit=>{
    const name=localeName(kit,language);
    return name && (!search||name.toLowerCase().includes(search)||String(kit.id)===search);
  }).slice(0,30).map(kit=>({ id:Number(kit.id), name:localeName(kit,language), unitCents:cents(kit.price) }));
}

module.exports = { buildSnapshot, publicSnapshot, validateIssue, catalog };
