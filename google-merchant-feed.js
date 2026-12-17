'use strict';

const { createHash } = require('node:crypto');
const { catalog } = require('./localization');
const products = require('./public/product-storefront');

const columns = ['id','item_group_id','title','description','link','image_link','availability',
  'price','brand','condition','google_product_category','product_type','size','identifier_exists'];
const category = 'Arts & Entertainment > Hobbies & Creative Arts > Arts & Crafts > Art & Craft Kits';
const clean = value => String(value ?? '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
const truncate = (value, limit) => Array.from(clean(value)).slice(0, limit).join('');
const cell = value => {
  const text = clean(value);
  return text.includes('"') ? '"' + text.replaceAll('"','""') + '"' : text;
};

function sizeOf(option) {
  if (!option) return { label:'', key:'standard' };
  const label = clean(option.label).replace(/^(size|format)\s*:\s*/i,'');
  // Keep the original Merchant IDs stable across translations and template changes.
  const dimensions = /(?:^|[^\d.])(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(cm|mm|in(?:ches)?|po(?:uces)?)?\b/i.exec(label);
  if (dimensions) {
    const [, width, height, unit] = dimensions;
    const size = width + 'x' + height + ' ' + (/^(cm|mm)$/i.test(unit) ? unit.toLowerCase() : 'in');
    return { label:size, key:size.replace(' ','') };
  }
  return { label:truncate(label,100), key:createHash('sha256').update(option.id).digest('hex').slice(0,16) };
}

function imageUrl(kit, origin) {
  for (const source of products.imageList(kit)) {
    try {
      const url = new URL(source, origin);
      if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
    } catch { /* Try the next public image. */ }
  }
}

function merchantFeed(publicKits, origin) {
  const lines = [columns.join('\t')];
  const seen = new Set();
  for (const kit of catalog(publicKits,'en')) {
    if (kit.visible === false || !kit.id || !clean(kit.name) || !kit.publicPath) continue;
    const image = imageUrl(kit, origin);
    if (!image) continue;
    const sizes = products.variants(kit);
    if (!sizes.length && kit.sizeOptions?.length) continue;
    const group = 'arty-' + kit.id;
    const contents = products.inclusions(kit).map(item=>item.en).join(', ');
    const description = [kit.description || kit.shortDesc || kit.name + ' DIY painting kit.',
      contents && 'Includes: ' + contents].filter(Boolean).join(' ');
    for (const option of sizes.length ? sizes : [null]) {
      const price = products.unitPrice(kit, option);
      if (!Number.isFinite(price) || price <= 0) continue;
      const size = sizeOf(option);
      const id = group + '-' + size.key;
      if (seen.has(id)) throw new Error('Duplicate Merchant product ID: ' + id);
      seen.add(id);
      const link = new URL('/en' + kit.publicPath, origin);
      if (option) link.searchParams.set('size',option.id);
      const suffix = ' - DIY Painting Kit' + (size.label ? ' ' + size.label : '');
      const title = truncate(kit.name,150 - suffix.length) + suffix;
      lines.push([id, group, title, truncate(description,5000), link.href, image,
        kit.inStock === false ? 'out_of_stock' : 'in_stock', price.toFixed(2) + ' CAD',
        'Creation Arty', 'new', category, 'DIY Painting Kits', size.label, 'no'].map(cell).join('\t'));
    }
  }
  // Do not replace the entire Google catalog with a header during a read failure.
  if (!seen.size) throw new Error('No eligible public kits');
  return lines.join('\r\n') + '\r\n';
}

module.exports = { merchantFeed };
