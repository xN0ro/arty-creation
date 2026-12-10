'use strict';
const {I18n,catalog:localizeCatalog}=require('./localization');
const productStorefront=require('./public/product-storefront');
const stripeState=require('./stripe-reconciliation');
const money=n=>Number((Number(n)||0).toFixed(2));
const validPrice=value=>(typeof value==='number'||(typeof value==='string'&&value.trim()))&&Number.isSafeInteger(stripeState.cents(value))&&Number(value)>=0;
function resolveProductConfiguration(kit, raw) {
  const input = raw.customData && typeof raw.customData === 'object' ? raw.customData : {};
  const sizeOptions = Array.isArray(kit.sizeOptions) ? kit.sizeOptions : [];
  const addOns = Array.isArray(kit.addOns) ? kit.addOns : [];
  const requestedSizeId = String(input.sizeId || '').trim();
  if (input.addOnIds != null && !Array.isArray(input.addOnIds)) return {error:I18n.t('Option invalide')};
  const requestedAddOnIds = [...new Set(Array.isArray(input.addOnIds) ? input.addOnIds.map(id => String(id).trim()).filter(Boolean) : [])];
  let selectedSize = null;
  if (sizeOptions.length) {
    selectedSize = sizeOptions.find(option => String(option.id) === requestedSizeId && option.active !== false);
    if (!selectedSize) return { error: I18n.msg`Choisissez un format valide pour ${kit.name}` };
  } else if (requestedSizeId) return { error: I18n.t('Format indisponible') };
  const choices = productStorefront.tracingChoices(kit, selectedSize);
  const requestedTracing = input.canvasTracing;
  if (requestedTracing !== undefined && !choices.includes(requestedTracing)) return {
    error:I18n.language()==='en' ? 'This canvas tracing choice is unavailable for the selected size.' : 'Ce choix de traçage est indisponible pour le format sélectionné.'
  };
  // Existing saved carts omit this field. Keep a deterministic fulfillment choice for them.
  const canvasTracing = requestedTracing ?? choices[0];
  const selectedAddOns = requestedAddOnIds.map(id => addOns.find(option => String(option.id) === id && option.active !== false));
  if (selectedAddOns.some(option => !option)) return { error: I18n.msg`Une option choisie pour ${kit.name} n’est plus disponible` };
  if ([selectedSize, ...selectedAddOns].some(option => option && !validPrice(option.priceDelta ?? 0))) return { error: I18n.t('Prix invalide') };
  const sizePrice = Math.max(0, Number(selectedSize?.priceDelta) || 0);
  const addOnPrice = selectedAddOns.reduce((sum, option) => sum + Math.max(0, Number(option.priceDelta) || 0), 0);
  const configured = Boolean(selectedSize || selectedAddOns.length || canvasTracing);
  const sizeLabel = selectedSize?.label || '';
  const addOnLabels = selectedAddOns.map(option => option.label);
  const sizeLabelEn = selectedSize ? localizeCatalog(selectedSize,'en').label : '';
  const addOnLabelsEn = selectedAddOns.map(option => localizeCatalog(option,'en').label);
  return {
    extraPrice: money(sizePrice + addOnPrice),
    customData: configured ? {
      kind: 'configured-kit',
      kitId: kit.id,
      sizeId: selectedSize?.id || '',
      sizeLabel,
      addOnIds: selectedAddOns.map(option => option.id),
      addOnLabels,
      ...(canvasTracing ? {canvasTracing} : {}),
      selectionLabel: [sizeLabel, productStorefront.canvasLabel(canvasTracing,'fr'), ...addOnLabels].filter(Boolean).join(' · '),
      translations:{en:{
        sizeLabel:sizeLabelEn,
        addOnLabels:addOnLabelsEn,
        selectionLabel:[sizeLabelEn, productStorefront.canvasLabel(canvasTracing,'en'), ...addOnLabelsEn].filter(Boolean).join(' · ')
      }}
    } : null
  };
}
module.exports={resolveProductConfiguration};
