/* Product data and catalog markup shared by the browser and server. */
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ArtyProducts = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  const materials = [
    ['canvas', 'Toile à peindre', 'Painting canvas', ['toile']],
    ['canvas-pair', 'Deux toiles à peindre', 'Two painting canvases', ['2 toiles', '2 painting canvas']],
    ['acrylic', 'Peinture acrylique', 'Acrylic paint'],
    ['brushes', 'Pinceaux', 'Brushes', ['pinceaux adaptés au projet', 'brushes suited to the project']],
    ['palette', 'Palette de mélange et bâtonnet', 'Mixing palette and mixing stick', ['palette et bâtonnet']],
    ['carbon', 'Papier carbone pour le traçage', 'Carbon paper for tracing', ['papier carbone']],
    ['sketch', 'Croquis en noir et blanc', 'Black-and-white sketch', ['croquis']],
    ['guide', 'Guide d’instructions étape par étape', 'Step-by-step instruction guide', ['guide d’instructions']],
    ['video', 'Tutoriel vidéo', 'Video tutorial']
  ].map(([id, fr, en, aliases = []]) => ({id, fr, en, aliases}));
  const fullList = 'Toile, peinture acrylique, pinceaux, palette et bâtonnet, papier carbone, croquis, guide d’instructions, tutoriel vidéo.';
  const pairsList = '2 Toiles, peinture acrylique, pinceaux, palette et bâtonnet, papier carbone, croquis, guide d’instructions, tutoriel vid';
  const truncatedList = 'Toile à peindre Peinture acrylique Pinceaux adaptés au projet Palette de mélange et bâtonnet Papier carbone pour le traç';
  const normalize = value => String(value ?? '').normalize('NFC').toLowerCase().replace(/[’‘]/g,"'").replace(/[.。]+$/,'').replace(/\s+/g,' ').trim();
  const optionalEasel = value => /^(?:optional easel|easel optional|chevalet en option|chevalet facultatif)$/.test(normalize(value).replace(/[()]/g,''));
  const materialValue = value => typeof value === 'string' ? value : value?.label || value?.name || '';
  const listOf = value => Array.isArray(value) ? value : typeof value === 'string' && value.trim() ? [value] : [];
  const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const currencyValue = number => Math.round((Number(number) || 0) * 100) / 100;

  function reviewIncludes(kit) {
    const originals = {fr:listOf(kit?.includes), en:listOf(kit?.translations?.en?.includes)};
    const found = new Map();
    const unresolved = [];
    const separate = [];
    const add = ids => {
      for (const id of ids) {
        const {aliases, ...item} = materials.find(row=>row.id===id);
        found.set(id,item);
      }
    };
    const singles = materials.filter(item=>item.id!=='canvas-pair').map(item=>item.id);
    for (const lang of ['fr','en']) for (const original of originals[lang]) {
      const value = materialValue(original);
      if (!value.trim()) continue;
      if (optionalEasel(value)) { separate.push({lang,value}); continue; }
      // These are the exact compound formats observed in the catalog.
      if (value.trim() === fullList) { add(singles); continue; }
      if (value.trim() === pairsList) {
        add(['canvas-pair',...singles.slice(1,-1)]);
        unresolved.push({lang,value});
        continue;
      }
      if (value.trim() === truncatedList) {
        add(singles.slice(0,5));
        unresolved.push({lang,value});
        continue;
      }
      const known = materials.find(item=>[item.fr,item.en,...item.aliases].some(label=>normalize(label)===normalize(value)));
      if (known) add([known.id]);
      else unresolved.push({lang,value});
    }
    if (found.has('canvas-pair')) found.delete('canvas');
    const rows = found.has('canvas-pair') ?
      [found.get('canvas-pair'),...[...found.values()].filter(row=>row.id!=='canvas-pair')] : [...found.values()];
    return {rows,originals,unresolved,separate};
  }

  function inclusions(kit) {
    return (Array.isArray(kit?.includedItems) ? kit.includedItems : reviewIncludes(kit).rows)
      .filter(item=>item && item.id && item.fr && item.en && !optionalEasel(item.fr) && !optionalEasel(item.en));
  }

  function kitType(kit) {
    if (['trace','pretraced'].includes(kit?.productFacts?.type)) return kit.productFacts.type;
    const description = kit?.description || '';
    if (/déjà trac|pré[- ]?trac|pre[- ]?trac/i.test(description)) return 'pretraced';
    const ids = new Set(inclusions(kit).map(row=>row.id));
    return ids.has('carbon') && ids.has('sketch') ? 'trace' : '';
  }

  function options(raw, prefix) {
    return listOf(raw).map((value,index)=>{
      if (typeof value === 'string') value = {label:value};
      const label = String(value?.label || value?.name || '').trim();
      if (!label || value.active === false) return null;
      return {...value,id:String(value.id || prefix+'-'+(index+1)),label,priceDelta:currencyValue(value.priceDelta ?? value.price)};
    }).filter(Boolean);
  }

  function variants(kit) {
    return options(kit.sizeOptions,'size');
  }

  const canvasLabels = {
    pretraced: { fr:'Toile avec dessin prétracé', en:'Pre-traced canvas' },
    untraced: { fr:'Toile sans dessin prétracé', en:'Untraced canvas' }
  };

  function canvasFormat(option) {
    for (const label of [option?.label, option?.translations?.en?.label]) {
      const match = /(?:^|[^\d])(11\s*[x×]\s*14|9\s*[x×]\s*12)(?!\d)/i.exec(label || '');
      if (match) return match[1].toLowerCase().replace(/\s/g, '').replace('×', 'x');
    }
    return '';
  }

  function tracingChoices(kit, size) {
    if (!kit.canvasOptionsEnabled) return [];
    const format = canvasFormat(size);
    return format === '11x14' ? ['pretraced'] : format === '9x12' ? ['pretraced','untraced'] : [];
  }

  function canvasLabel(value, language) {
    return canvasLabels[value]?.[language === 'en' ? 'en' : 'fr'] || '';
  }

  function selectedTracing(kit, size, value) {
    const choices = tracingChoices(kit, size);
    if (choices.includes(value)) return value;
    if (choices.includes(kit.canvasTracingDefault)) return kit.canvasTracingDefault;
    return choices[0] || '';
  }

  function canvasControls(kit, size, language, value) {
    const choices = tracingChoices(kit, size);
    const en = language === 'en';
    if (choices.length === 1) {
      return '<p class="product-canvas-included">' + (en ? 'Pre-traced canvas included' : 'Toile avec dessin prétracé incluse') + '</p>';
    }
    if (!choices.length) return '';
    const selected = selectedTracing(kit, size, value);
    return '<fieldset class="product-option-group"><legend>' + (en ? 'Canvas tracing' : 'Traçage de la toile') +
      '</legend><div class="product-size-grid">' + choices.map(choice =>
        '<label class="product-size-option"><input type="radio" name="productTracing" value="' + choice + '"' +
        (choice === selected ? ' checked' : '') + ' onchange="updateProductPrice(' + Number(kit.id) +
        ')"><span><strong>' + canvasLabel(choice, language) + '</strong></span></label>'
      ).join('') + '</div></fieldset>';
  }

  function startingVariant(kit) {
    return variants(kit).sort((a,b)=>a.priceDelta-b.priceDelta || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0] || null;
  }

  function defaultVariant(kit) {
    return variants(kit).find(option=>option.id===kit.defaultSizeId) || startingVariant(kit);
  }

  function unitPrice(kit, size, extras = [], regular = false) {
    const base = regular ? kit.originalPrice ?? kit.price : kit.effectivePrice ?? kit.salePrice ?? kit.price;
    return currencyValue((Number(base) || 0) + (size?.priceDelta || 0) + extras.reduce((sum,item)=>sum+item.priceDelta,0));
  }

  const sortValues = ['featured','newest','price-asc','price-desc','name'];
  const blankFilters = () => ({category:'all',stock:'all',search:'',priceMin:'',priceMax:'',sort:'featured'});
  const queryKeys = {category:'cat',stock:'stock',search:'q',priceMin:'min',priceMax:'max',sort:'sort'};

  function readFilters(query, category = 'all') {
    const params = new URLSearchParams(query);
    const filters = blankFilters();
    filters.category = params.get('cat') || String(category);
    filters.stock = params.get('stock') === 'in' ? 'in' : 'all';
    filters.search = (params.get('q') || '').slice(0,160);
    for (const key of ['priceMin','priceMax']) {
      const value = params.get(queryKeys[key]);
      if (value && /^(?:\d{1,6}(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) filters[key] = value;
    }
    if (sortValues.includes(params.get('sort'))) filters.sort = params.get('sort');
    return filters;
  }

  function filterQuery(filters, existing = '') {
    const params = new URLSearchParams(existing);
    const defaults = blankFilters();
    for (const [key,param] of Object.entries(queryKeys)) {
      if (filters[key] && filters[key] !== defaults[key]) params.set(param,filters[key]);
      else params.delete(param);
    }
    return params.toString();
  }

  function categoriesOf(kit) {
    return [...new Set([kit.categoryId,...(Array.isArray(kit.categoryIds)?kit.categoryIds:[])].filter(id=>id!=null).map(String))];
  }

  const searchable = value => normalize(value).normalize('NFD').replace(/\p{M}/gu,'');
  const startingPrice = kit => unitPrice(kit,startingVariant(kit));
  function filterKits(kits, filters, language, field) {
    const search = searchable(filters.search);
    const has = kit => !search || ['name','description','shortDesc'].some(key=>[kit[key],kit.translations?.en?.[key]].some(value=>searchable(value).includes(search)));
    const priceFits = kit => (!filters.priceMin || startingPrice(kit)>=Number(filters.priceMin)) && (!filters.priceMax || startingPrice(kit)<=Number(filters.priceMax));
    const nameSort = (a,b) => String(field(a,'name')).localeCompare(String(field(b,'name')),language==='en'?'en-CA':'fr-CA') || Number(a.id)-Number(b.id);
    return kits.filter(kit=>kit.visible!==false && has(kit) && priceFits(kit) && (filters.stock!=='in' || kit.inStock!==false)
      && (filters.category==='all' || categoriesOf(kit).includes(String(filters.category)))).sort((a,b)=>{
      if (filters.sort==='price-asc') return startingPrice(a)-startingPrice(b) || nameSort(a,b);
      if (filters.sort==='price-desc') return startingPrice(b)-startingPrice(a) || nameSort(a,b);
      if (filters.sort==='newest') return Number(b.id)-Number(a.id);
      if (filters.sort==='name') return nameSort(a,b);
      // The default stays in the same order across language changes.
      return Number(!!b.featured)-Number(!!a.featured) || Number(a.id)-Number(b.id);
    });
  }

  function categoryFilters(kits,categories,filters,field,t) {
    const counts=new Map();
    kits.forEach(kit=>categoriesOf(kit).forEach(id=>counts.set(id,(counts.get(id)||0)+1)));
    const display=[{id:'all',name:t('Tous'),count:kits.length},...categories.map(category=>({
      id:String(category.id),name:field(category,'name'),count:counts.get(String(category.id))||0
    })).filter(category=>category.count || category.id===filters.category)];
    return display.map(category=>{
      const active=category.id===filters.category;
      return '<button type="button" class="catalog-pill'+(active?' active':'')+'" data-category="'+escape(category.id)+'" aria-pressed="'+active+'" onclick="setCatalogFilter(\'category\',this.dataset.category)">'+
        escape(category.name)+' <span>'+category.count+'</span></button>';
    }).join('');
  }

  function imageList(kit) {
    return [...new Set([...(Array.isArray(kit.images)?kit.images:[]),kit.image]
      .filter(src=>typeof src==='string' && src.trim() && !/^\s*(?:javascript|data):/i.test(src)))];
  }

  const cardSizes = '(max-width: 620px) 45vw, (max-width: 980px) 29vw, (max-width: 1220px) 23vw, (max-width: 1699px) 18vw, 270px';
  const gallerySizes = '(max-width: 820px) min(92vw, 620px), (max-width: 1800px) 45vw, 840px';

  function artworkSourceSet(source, gallery = false) {
    if (!/^\/uploads\/[\w.-]+\.(?:jpe?g|png|webp|avif)$/i.test(source) || /\.(?:optimized|art-\d+)\.webp$/i.test(source)) return '';
    const widths = gallery ? [400,640,960] : [240,400,640];
    return widths.map(width=>source+'?art='+width+' '+width+'w').join(', ');
  }

  function artworkAttributes(source, gallery = false) {
    const srcset=artworkSourceSet(source,gallery);
    return 'src="'+escape(source)+'"'+(srcset?' srcset="'+escape(srcset)+'" sizes="'+(gallery?gallerySizes:cardSizes)+'"':'')+
      ' onerror="if(this.srcset){this.removeAttribute(\'srcset\')}else{this.hidden=true}"';
  }

  function card(kit, {field,href,t,currency,category='',priority=false,lead=false}) {
    const name = field(kit,'name');
    const image = imageList(kit)[0];
    const start = startingVariant(kit);
    const price = unitPrice(kit,start);
    const regular = unitPrice(kit,start,[],true);
    const from = variants(kit).some(size=>size.priceDelta!==start?.priceDelta);
    const status = kit.inStock===false ? t('Épuisé') : regular>price ? t('En promotion') : kit.featured ? t('Populaire') : '';
    const alt = field(kit,'imageAlt') || name;
    return '<a class="kit-card catalog-kit-card" href="'+escape(href)+'" data-catalog-product="'+escape(kit.id)+'">'+
      '<div class="kit-card-img">'+(image?'<img '+artworkAttributes(image)+' alt="'+escape(alt)+'" width="400" height="500" '+(priority?'loading="eager"':'loading="lazy" decoding="async"')+(lead?' fetchpriority="high"':'')+'>':'')+
      '<span class="catalog-image-placeholder" aria-hidden="true">'+escape(t('Image à venir'))+'</span>'+
      '</div><div class="kit-card-body"><div class="catalog-card-meta">'+(category?'<p class="kit-card-category">'+escape(category)+'</p>':'')+
      (status?'<span class="catalog-card-badge'+(kit.inStock===false?' is-out':'')+'">'+escape(status)+'</span>':'')+'</div>'+
      '<h3 class="kit-card-title">'+escape(name)+'</h3><div class="kit-card-footer">'+
      (from?'<span class="catalog-price-from">'+escape(t('À partir de'))+'</span>':'')+
      '<span class="kit-card-price">'+escape(currency(price))+'</span>'+
      (regular>price?'<del>'+escape(currency(regular))+'</del>':'')+'</div></div></a>';
  }

  function emptyResults(t) {
    return '<div class="catalog-empty"><h2>'+escape(t('Aucun produit trouvé'))+'</h2><p>'+escape(t('Essayez d’autres mots ou retirez les filtres.'))+'</p><button class="btn btn-ghost" type="button" onclick="resetCatalogFilters()">'+escape(t('Réinitialiser les filtres'))+'</button></div>';
  }

  function countLabel(count) {
    return count+' '+(count===1?'kit':'kits');
  }

  function shippingOffer(config) {
    const shipping = config?.shipping;
    return shipping?.enabled && shipping.freeShippingEnabled && Number(shipping.freeShippingThreshold)>0 ? Number(shipping.freeShippingThreshold) : null;
  }

  function formatShippingOffer(amount,t,currency) {
    return t('Livraison gratuite dès {0} de produits physiques admissibles après rabais.',[currency(amount)]);
  }
  function shippingProgress(quote,t,currency) {
    const threshold=Number(quote?.freeShippingThreshold);
    if(!quote?.needsShipping || !(threshold>0))return null;
    if(quote.freeShippingApplied)return {achieved:true,message:t('Livraison gratuite appliquée.')};
    const remaining=currencyValue(threshold-Number(quote.shippingQualifyingSubtotal||0));
    return remaining>0?{achieved:false,message:t('Ajoutez {0} de produits physiques admissibles après rabais pour obtenir la livraison gratuite.',[currency(remaining)])}:null;
  }

  function relatedKits(kit, kits) {
    const category = new Set(categoriesOf(kit));
    return kits.filter(candidate=>String(candidate.id)!==String(kit.id) && candidate.inStock!==false &&
      categoriesOf(candidate).some(id=>category.has(id))).slice(0,4);
  }

  function optionLabel(option, field) {
    return field(option,'label').replace(/^format\s*:\s*/i,'').replace(/\s*[xX]\s*(?=\d)/g,' × ');
  }

  function productView(kit, {language,field,t,currency,link,category,config,related=[],back=link('/products'),selection={}}) {
    const images = imageList(kit);
    const name=field(kit,'name');
    const altFor=index=>index===0 ? field(kit,'imageAlt') || name : t('{0}, image {1}',[name,index+1]);
    const sizes=variants(kit);
    const activeSize=sizes.find(option=>option.id===selection.sizeId) || defaultVariant(kit);
    const extras=options(kit.addOns,'addon');
    const activeExtras=extras.filter(option=>selection.addOnIds?.includes(option.id));
    const activeImage=Number.isInteger(selection.image) && images[selection.image] ? selection.image : 0;
    const qty=Math.min(10,Math.max(1,Number(selection.qty)||1));
    const inStock=kit.inStock!==false;
    const price=unitPrice(kit,activeSize,activeExtras);
    const regular=unitPrice(kit,activeSize,activeExtras,true);
    const tracing=selectedTracing(kit,activeSize,selection.canvasTracing);
    const summary=[activeSize?optionLabel(activeSize,field):'',canvasLabel(tracing,language),activeExtras.length?t('Options sélectionnées · {0}',[activeExtras.map(option=>field(option,'label')).join(', ')]):''].filter(Boolean).join(' · ');
    const heading=(tag,key)=>'<'+tag+'>'+escape(t(key))+'</'+tag+'>';
    const description=field(kit,'description') || field(kit,'shortDesc');
    const id=Number(kit.id);
    const button=(className,key,action,disabled=false)=>'<button class="'+className+'" type="button" onclick="'+action+'"'+(disabled?' disabled':'')+'>'+escape(t(key))+'</button>';
    const zoom=images.length?button('product-image-zoom','Agrandir l’image','openProductLightbox(this)'):'';
    const galleryArrows=images.length>1?
      '<button class="product-image-nav product-image-prev" type="button" onclick="stepProductImage(-1)" aria-label="'+escape(t('Image précédente'))+'">‹</button>'+
      '<button class="product-image-nav product-image-next" type="button" onclick="stepProductImage(1)" aria-label="'+escape(t('Image suivante'))+'">›</button>'+
      '<span class="product-photo-count" id="productPhotoCount">'+escape(t('Photo'))+' '+(activeImage+1)+' / '+images.length+'</span>':'';
    const thumbnails=images.length>1?'<div class="product-thumbs">'+images.map((src,index)=>
      '<button type="button" class="product-thumb'+(index===activeImage?' active':'')+'" data-image="'+escape(src)+'" data-alt="'+escape(altFor(index))+'" onclick="switchProductImage(this)" aria-label="'+escape(altFor(index))+'" aria-pressed="'+(index===activeImage)+'"><img src="'+escape(src)+'" alt="" loading="lazy" decoding="async" onerror="this.hidden=true"></button>'
    ).join('')+'</div>':'';
    const gallery='<section class="product-gallery product-gallery-pro"><div class="product-main-media">'+
      (images.length?'<img '+artworkAttributes(images[activeImage],true)+' class="product-main-img" id="pMainImg" data-index="'+activeImage+'" alt="'+escape(altFor(activeImage))+'" width="800" height="1000" fetchpriority="high">':'')+
      '<span class="catalog-image-placeholder">'+escape(t('Image à venir'))+'</span>'+'</div>'+((zoom || thumbnails)?'<div class="product-gallery-tools">'+thumbnails+galleryArrows+zoom+'</div>':'')+'</section>';
    const sizesHTML=sizes.length?'<fieldset class="product-option-group"><legend>'+escape(t('Choisissez votre format'))+'</legend><div class="product-size-grid">'+sizes.map(option=>
      '<label class="product-size-option"><input type="radio" name="productSize" value="'+escape(option.id)+'" '+(option.id===activeSize?.id?'checked':'')+' onchange="updateProductPrice('+id+')"><span><strong>'+escape(optionLabel(option,field))+'</strong><small>'+escape(currency(unitPrice(kit,option)))+'</small></span></label>'
    ).join('')+'</div></fieldset>':'';
    const extrasHTML=extras.length?'<fieldset class="product-option-group"><legend>'+escape(t('Accessoires facultatifs'))+'</legend><div class="product-addon-list">'+extras.map(option=>
      '<label class="product-addon-option"><input class="product-addon-input" type="checkbox" value="'+escape(option.id)+'" '+(activeExtras.includes(option)?'checked':'')+' onchange="updateProductPrice('+id+')"><span class="product-addon-check" aria-hidden="true">✓</span><span class="product-addon-copy"><strong>'+escape(field(option,'label'))+'</strong>'+
      (field(option,'description')?'<small>'+escape(field(option,'description'))+'</small>':'')+'</span><b>'+escape(option.priceDelta>0?'+ '+currency(option.priceDelta):t('Sans supplément'))+'</b></label>'
    ).join('')+'</div></fieldset>':'';
    const type=kitType(kit);
    const shipping=shippingOffer(config);
    const quantity='<div class="product-qty-row"><label for="pQty">'+escape(t('Quantité'))+'</label><div class="qty-ctrl">'+
      '<button type="button" class="qty-btn" onclick="chgQty(-1)" aria-label="'+escape(t('Réduire la quantité'))+'"'+(qty===1?' disabled':'')+'>−</button>'+
      '<input class="qty-val" id="pQty" value="'+qty+'" readonly data-kit-id="'+id+'" inputmode="none">'+
      '<button type="button" class="qty-btn" onclick="chgQty(1)" aria-label="'+escape(t('Augmenter la quantité'))+'"'+(qty===10?' disabled':'')+'>+</button></div></div>';
    const purchase='<section class="product-info product-info-pro"><div class="product-meta-line">'+
      (category?'<span class="product-cat">'+escape(category)+'</span>':'')+
      '<span class="product-stock-status '+(inStock?'is-in':'is-out')+'"><i></i>'+escape(t(inStock?'En stock':'Épuisé'))+'</span></div>'+
      '<h1>'+escape(name)+'</h1>'+(description?'<p class="product-desc">'+escape(description)+'</p>':'')+
      '<div class="product-purchase-card">'+sizesHTML+'<div id="productCanvasTracing" data-format="'+canvasFormat(activeSize)+'">'+canvasControls(kit,activeSize,language,tracing)+'</div>'+extrasHTML+'<div class="product-purchase-meta">'+quantity+
      '<div class="product-price-line" aria-live="polite"><div><span>'+escape(t('Prix par kit'))+'</span><div class="product-configured-price"><strong id="productConfiguredPrice">'+escape(currency(price))+'</strong>'+
      '<del id="productConfiguredCompare"'+(regular>price?'':' hidden')+'>'+escape(currency(regular))+'</del></div></div>'+
      '<div id="productSubtotalRow"'+(qty>1?'':' hidden')+'><span>'+escape(t('Sous-total'))+'</span><strong id="productSubtotal">'+escape(currency(currencyValue(qty*price)))+'</strong></div></div></div>'+
      '<p id="productSelectionSummary"'+(summary?'':' hidden')+'>'+escape(summary)+'</p>'+
      '<div class="product-actions">'+button('btn product-add-button',inStock?'Ajouter au panier':'Épuisé','addToCart('+id+')',!inStock)+
      button('btn btn-ghost product-buy-now','Acheter maintenant','buyNow('+id+')',!inStock)+'</div>'+
      button('product-bundle-button','Créer un forfait avec ce kit','startBundleWithKit('+id+')',!inStock)+
      '<p class="product-checkout-note" id="productShippingNote">'+escape(shipping?formatShippingOffer(shipping,t,currency):t('Les frais de livraison et les taxes sont calculés au paiement.'))+'</p></div></section>';
    const items=inclusions(kit);
    const included=items.length?'<section class="product-detail-card product-included-card">'+heading('h2','Ce qui est inclus')+
      '<ul>'+items.map(item=>'<li data-included-id="'+escape(item.id)+'">'+escape(item[language==='en'?'en':'fr'])+'</li>').join('')+'</ul></section>':'';
    const facts=kit.productFacts || {};
    const tutorial=kit.tutorialAvailability;
    const tutorialLanguages=tutorial?.languages?.length?tutorial.languages:facts.tutorialLanguages;
    const factsList=[
      !kit.canvasOptionsEnabled && type && ['Type de kit',t(type==='pretraced'?'Toile déjà tracée':'À tracer et à peindre')],
      sizes.length && ['Formats de toile',sizes.map(option=>optionLabel(option,field)).join(' · ')],
      facts.difficulty && ['Difficulté',t(({beginner:'Débutant',intermediate:'Intermédiaire',advanced:'Avancé'})[facts.difficulty])],
      facts.minutes && ['Temps de peinture estimé',t('{0} min',[facts.minutes])],
      facts.supplies?.[language] && ['À prévoir à la maison',facts.supplies[language]],
      tutorialLanguages?.length && ['Langues du tutoriel',tutorialLanguages.map(lang=>t(lang==='fr'?'Français':'Anglais')).join(' · ')]
    ].filter(Boolean);
    const factSection=factsList.length?'<section class="product-detail-card">'+heading('h2','Détails du kit')+
      '<dl class="product-facts">'+factsList.map(([label,value])=>'<div><dt>'+escape(t(label))+'</dt><dd>'+escape(value)+'</dd></div>').join('')+'</dl></section>':'';
    const guide=items.some(item=>item.id==='guide');
    const video=tutorial?.path || (items.some(item=>item.id==='video')?'/tutorials':'');
    const process=type || guide || video ? '<section class="product-detail-card">'+heading('h2','Comment ça fonctionne')+'<p>'+
      escape(t(type==='trace'?'Transférez le croquis sur la toile avec le papier carbone, puis peignez à votre rythme.':type==='pretraced'?'La toile est déjà tracée. Vous pouvez passer directement à la peinture.':'Peignez à votre rythme.'))+'</p>'+
      (guide?'<p>'+escape(t('Suivez le guide fourni avec votre kit.'))+'</p>':'')+
      (video?'<p><a href="'+escape(link(video))+'">'+escape(t(tutorial?.path?'Voir les tutoriels de ce kit':'Explorer les tutoriels de peinture'))+'</a></p>':'')+'</section>':'';
    const support='<section class="product-detail-card">'+heading('h2','Livraison, retours et assistance')+
      '<p><a href="'+escape(link('/')+'#/policies')+'">'+escape(t('Consulter les politiques d’achat'))+'</a></p>'+
      '<p><a href="'+escape(link('/contact'))+'">'+escape(t('Poser une question à l’équipe Arty'))+'</a></p></section>';
    const relatedHTML=related.length?'<section class="product-related">'+heading('h2','D’autres kits à découvrir')+'<div class="product-related-grid">'+
      related.map(item=>card(item,{field,t,currency,href:link(item.publicPath||'/products/kit-'+item.id)})).join('')+'</div></section>':'';
    return '<nav class="product-breadcrumb" aria-label="'+escape(t('Fil d’Ariane'))+'"><a href="'+escape(link('/'))+'">'+escape(t('Accueil'))+'</a><span aria-hidden="true">›</span>'+
      '<a href="'+escape(back)+'" data-catalog-return>'+escape(t('Kits de peinture'))+'</a><span aria-hidden="true">›</span><span aria-current="page">'+escape(name)+'</span></nav>'+
      '<a class="product-back" href="'+escape(back)+'" data-catalog-return>← '+escape(t('Retour aux kits'))+'</a>'+
      '<div class="product-layout product-layout-pro">'+gallery+purchase+'</div>'+
      '<div class="product-details-grid">'+included+factSection+process+support+'</div>'+relatedHTML;
  }

  return {reviewIncludes,inclusions,optionalEasel,kitType,canvasFormat,canvasLabel,tracingChoices,selectedTracing,canvasControls,options,variants,startingVariant,defaultVariant,unitPrice,startingPrice,
    blankFilters,readFilters,filterQuery,categoriesOf,filterKits,categoryFilters,imageList,artworkSourceSet,card,emptyResults,countLabel,shippingOffer,shippingProgress,formatShippingOffer,currencyValue,relatedKits,optionLabel,productView};
});
