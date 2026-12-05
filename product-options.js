'use strict';

const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const products = require('./public/product-storefront');

const VERSION = 1;
const optionFields = ['sizeOptions', 'addOns', 'canvasTracingDefault'];
const editableFields = ['price', 'categoryId', 'visible', 'active', 'easel', 'optionTemplateId', ...optionFields];
const paintingCategories = new Set(['femme-fleur', 'nature-animaux', 'romantique', 'zodiaque', 'enfants', 'familial', 'duo', 'saisonniers', 'peinture-pour-enfants']);
const previewSecret = randomBytes(32);
const easelPattern = /\b(?:chevalets?|easels?)\b/i;
const english = option => option.translations?.en?.label || '';
const asId = value => String(value ?? '');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

function backupBeforeMigration(file) {
  const original = fs.readFileSync(file);
  if (JSON.parse(original).productOptionsVersion >= VERSION) return;
  const destination = file + '.before-product-options-v1-' + randomUUID() + '.bak';
  const temporary = destination + '.tmp';
  try {
    fs.writeFileSync(temporary, original, { flag:'wx', mode:0o600, flush:true });
    if (!fs.readFileSync(temporary).equals(original)) throw new Error('Database backup verification failed');
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force:true });
  }
  console.info('Product options migration backup verified:', destination, createHash('sha256').update(original).digest('hex'));
}

function templateFor(db, id) {
  return id ? (db.productTemplates || []).find(template => asId(template.id) === asId(id)) : undefined;
}

function choiceKey(option, field) {
  return field === 'sizeOptions' ? products.canvasFormat(option) || String(option.label || '').trim().toLowerCase() :
    String(option.label || '').trim().toLowerCase();
}

function preserveChoiceIds(next, previous = [], field) {
  if (!Array.isArray(next)) return [];
  const used = new Set();
  const result = next.map(option => {
    const key = choiceKey(option, field);
    const match = previous.find(item => item.id === option.id && !used.has(item.id)) ||
      previous.find(item => choiceKey(item, field) === key && !used.has(item.id));
    if (!match) return null;
    used.add(match.id);
    return { ...option, id:match.id };
  });
  return result.map((value, index) => {
    if (value) return value;
    const option = next[index];
    let id = option.id;
    while (used.has(id)) id += '-new';
    used.add(id);
    return { ...option, id };
  });
}

function resolveKit(db, kit) {
  const template = templateFor(db, kit.optionTemplateId);
  const overrides = Array.isArray(kit.optionOverrides) ? kit.optionOverrides : [];
  const result = { ...kit };
  if (template) {
    for (const field of optionFields) {
      if (overrides.includes(field)) continue;
      result[field] = field === 'canvasTracingDefault' ? template[field] :
        preserveChoiceIds(template[field], kit[field] || [], field);
    }
  }
  const category = (db.categories || []).some(row =>
    products.categoriesOf(kit).includes(String(row.id)) && paintingCategories.has(row.slug)
  );
  result.canvasOptionsEnabled = (category || Boolean(products.kitType(kit)) ||
    products.inclusions(kit).some(item => item.id === 'canvas' || item.id === 'canvas-pair')) &&
    products.variants(result).some(option => products.canvasFormat(option));
  result.optionTemplateName = template?.name || '';
  return result;
}

function applyLink(db, kit, input, invalid) {
  const previous = resolveKit(db, kit);
  const requestedId = input.optionTemplateId === undefined ? kit.optionTemplateId : input.optionTemplateId;
  const template = requestedId ? templateFor(db, requestedId) : null;
  if (requestedId && !template) invalid('Modèle non trouvé', 'Template not found');
  if (input.optionOverrides !== undefined && (!Array.isArray(input.optionOverrides) ||
    input.optionOverrides.some(field => !optionFields.includes(field)))) invalid('Dérogations invalides', 'Invalid overrides');

  const next = { ...kit };
  if (template) {
    const overrides = input.optionOverrides ?? (asId(kit.optionTemplateId) === asId(template.id) ? kit.optionOverrides || [] : []);
    next.optionTemplateId = template.id;
    next.optionOverrides = [...new Set(overrides)];
  } else if (kit.optionTemplateId) {
    for (const field of optionFields) next[field] = previous[field];
    delete next.optionTemplateId;
    delete next.optionOverrides;
  }
  return next;
}

function easels(kit) {
  return (kit.addOns || []).filter(option => easelPattern.test(option.label || '') || easelPattern.test(english(option)));
}

function changeEasels(kit, change, invalid) {
  const { available, price } = change;
  if (available !== undefined && typeof available !== 'boolean') invalid('Disponibilité invalide', 'Invalid availability');
  if (price !== undefined) validatePrice(price, invalid);
  if (available === undefined && price === undefined) invalid('Choisissez une modification du chevalet', 'Choose an easel change');
  const ids = new Set(easels(kit).map(option => option.id));
  if (!ids.size && available === true) {
    if (price === undefined) invalid('Indiquez le prix pour ajouter un chevalet', 'Enter a price to add an easel');
    const used = new Set((kit.addOns || []).map(option => option.id));
    let id = 'easel';
    while (used.has(id)) id += '-option';
    return [...(kit.addOns || []), { id, label:'Chevalet en option', translations:{en:{label:'Optional easel'}}, priceDelta:price }];
  }
  return (kit.addOns || []).map(option => {
    if (!ids.has(option.id)) return option;
    const next = { ...option };
    if (available === true) delete next.active;
    if (available === false) next.active = false;
    if (price !== undefined) next.priceDelta = price;
    return next;
  });
}

function validatePrice(price, invalid) {
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 10000 ||
    Math.abs(Math.round(price * 100) - price * 100) > 0.000001) invalid('Prix invalide', 'Invalid price');
}

function validateTracing(value, invalid) {
  if (!['pretraced', 'untraced'].includes(value)) invalid('Choix de toile invalide', 'Invalid canvas tracing choice');
}

function validateChoices(rows, invalid, field) {
  const keys = new Set();
  if (!Array.isArray(rows) || rows.length > 16) invalid('Utilisez au maximum 16 choix', 'Use at most 16 choices');
  for (const row of rows) {
    if (!isObject(row) || typeof row.label !== 'string' || !row.label.trim() || row.label.trim().length > 80) {
      invalid('Chaque choix doit avoir un nom valide', 'Each choice needs a valid name');
    }
    validatePrice(row.priceDelta, invalid);
    const key = choiceKey(row, field);
    if (keys.has(key)) invalid('Chaque choix doit être unique', 'Each choice must be unique');
    keys.add(key);
  }
}

function planBulk(db, ids, patch, normalizeChoices, invalid) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 1) ||
    !isObject(patch) || !Object.keys(patch).length || Object.keys(patch).some(key => !editableFields.includes(key))) {
    invalid('Sélection ou modification invalide', 'Invalid selection or edit');
  }
  if (patch.price !== undefined) validatePrice(patch.price, invalid);
  if (patch.categoryId !== undefined && !(db.categories || []).some(row => row.id === patch.categoryId)) {
    invalid('Catégorie inconnue', 'Unknown category');
  }
  for (const field of ['active', 'visible']) {
    if (patch[field] !== undefined && typeof patch[field] !== 'boolean') invalid('Statut invalide', 'Invalid status');
  }
  if (patch.canvasTracingDefault !== undefined) validateTracing(patch.canvasTracingDefault, invalid);
  if (patch.easel !== undefined && (!isObject(patch.easel) ||
    Object.keys(patch.easel).some(key => !['available', 'price'].includes(key)))) invalid('Chevalet invalide', 'Invalid easel');
  for (const field of ['sizeOptions', 'addOns']) if (patch[field] !== undefined) validateChoices(patch[field], invalid, field);

  const selected = new Set(ids);
  const plan = [];
  for (const kit of db.kits || []) {
    if (!selected.delete(kit.id)) continue;
    const before = resolveKit(db, kit);
    const next = applyLink(db, kit, patch, invalid);
    for (const field of ['price', 'active', 'visible', 'categoryId']) {
      if (Object.hasOwn(patch, field)) next[field] = patch[field];
    }
    if (Object.hasOwn(patch, 'categoryId')) next.categoryIds = [patch.categoryId];
    if (Object.hasOwn(patch, 'active') && Object.hasOwn(kit, 'enabled')) next.enabled = patch.active;
    const linked = resolveKit(db,next);
    if (patch.sizeOptions !== undefined) {
      next.sizeOptions = preserveChoiceIds(normalizeChoices(patch.sizeOptions, 'size', linked.sizeOptions), linked.sizeOptions, 'sizeOptions');
    }
    if (patch.addOns !== undefined) {
      // Other options can be replaced independently of existing easels.
      if (easels({addOns:patch.addOns}).length) invalid('Modifiez les chevalets dans la section Chevalet', 'Edit easels in the Easel section');
      const retained = easels(linked);
      const other = preserveChoiceIds(normalizeChoices(patch.addOns, 'addon', linked.addOns),
        (linked.addOns || []).filter(option => !retained.includes(option)), 'addOns');
      next.addOns = [...retained, ...other];
      if (next.addOns.length > 16) invalid('Utilisez au maximum 16 options avec les chevalets', 'Use at most 16 add-ons including easels');
    }
    const overrides = new Set(next.optionOverrides);
    if (patch.sizeOptions !== undefined) overrides.add('sizeOptions');
    if (patch.addOns !== undefined) overrides.add('addOns');
    if (patch.easel) {
      const current = patch.addOns === undefined ? linked.addOns || [] : next.addOns;
      const changed = changeEasels({addOns:current}, patch.easel, invalid);
      if (!same(current, changed)) {
        next.addOns = changed;
        overrides.add('addOns');
      }
      if (next.addOns?.length > 16) invalid('Utilisez au maximum 16 options avec les chevalets', 'Use at most 16 add-ons including easels');
    }
    if (next.optionTemplateId) next.optionOverrides = [...overrides];
    const effective = resolveKit(db,next);
    if (patch.canvasTracingDefault !== undefined && products.variants(effective)
      .some(option => products.tracingChoices(effective, option).length === 2)) {
      next.canvasTracingDefault = patch.canvasTracingDefault;
      if (next.optionTemplateId && !overrides.has('canvasTracingDefault')) next.optionOverrides.push('canvasTracingDefault');
    }
    if ((patch.sizeOptions !== undefined || Object.hasOwn(patch, 'optionTemplateId')) &&
      next.defaultSizeId && !products.variants(effective).some(option => option.id === next.defaultSizeId)) next.defaultSizeId = '';
    const after = resolveKit(db, next);
    const touched = new Set(Object.keys(patch).flatMap(field => {
      if (field === 'easel') return ['addOns'];
      if (field === 'categoryId') return ['categoryId', 'categoryIds'];
      if (field === 'optionTemplateId') return ['optionTemplateId', 'optionOverrides', 'defaultSizeId', ...optionFields];
      if (field === 'sizeOptions') return ['sizeOptions', 'defaultSizeId'];
      return [field];
    }));
    if (next.optionTemplateId) touched.add('optionOverrides');
    const value = (record,field) => field === 'active' ? record.active !== false && record.enabled !== false : record[field];
    const changes = [...touched].filter(field => !same(value(before,field), value(after,field)) || !same(kit[field], next[field]))
      .map(field => ({ field, before:value(before,field) ?? null, after:value(after,field) ?? null }));
    plan.push({ kit, next, before, after, changes });
  }
  if (selected.size) invalid('Un produit sélectionné est introuvable', 'A selected product could not be found');
  return plan;
}

function previewToken(plan, patch, actor) {
  return createHmac('sha256', previewSecret)
    .update(JSON.stringify([actor, patch, plan.map(({kit, before, after}) => [kit, before, after])]))
    .digest('hex');
}

module.exports = { VERSION, backupBeforeMigration, resolveKit, applyLink, validateTracing, validateChoices, planBulk, previewToken, easels };
