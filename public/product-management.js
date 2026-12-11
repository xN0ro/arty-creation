(function() {
  'use strict';

  const selected = new Set();
  const pageSize = 24;
  const settings = {query:'', category:'', status:'', sort:'name', page:0};
  const tr = (fr, en) => I18n.language() === 'en' ? en : fr;
  const h = value => safeText(String(value ?? ''));
  const attr = value => safeAttr(String(value ?? ''));
  const field = (value, label, chosen) => `<option value="${attr(value)}"${String(value) === String(chosen) ? ' selected' : ''}>${h(label)}</option>`;
  const money = value => I18n.currency(toMoney(value));
  const defaultLabel = value => ArtyProducts.canvasLabel(value, I18n.language());
  const canvasLabel = tr => tr('Choix par défaut pour 9 × 12', 'Default for 9 × 12');
  const catalog = () => allKits || [];
  const categoryOptions = () => allCategories.map(category => field(category.id, I18n.field(category,'name'))).join('');
  const templateOptions = chosen => adminProductTemplates.map(template => field(template.id, template.name, chosen)).join('');
  const bulkLabels = () => ({
    price:tr('Prix de base','Base price'), categoryId:tr('Catégorie','Category'), categoryIds:tr('Catégories','Categories'),
    visible:tr('Visibilité','Visibility'), active:tr('Statut de vente','Sales status'),
    sizeOptions:tr('Formats de toile','Canvas sizes'), addOns:tr('Options et chevalets','Options and easels'),
    canvasTracingDefault:canvasLabel(tr), optionTemplateId:tr('Modèle partagé','Shared template'),
    optionOverrides:tr('Personnalisations','Overrides'), defaultSizeId:tr('Format par défaut','Default size')
  });
  let workspace, bulkDialog, templateDialog, pending;
  const canEdit = () => currentUser?.role === 'admin' || currentUser?.permissions?.includes('products');

  function productStatus(kit) {
    if (kit.visible === false) return ['hidden', tr('Masqué','Hidden')];
    if (kit.active === false || kit.enabled === false || kit.archivedAt || kit.deletedAt) return ['inactive', tr('Inactif','Inactive')];
    if (kit.inStock === false) return ['out', tr('Épuisé','Out of stock')];
    return ['active', tr('En vente','On sale')];
  }

  function matchingProducts() {
    const order = new Intl.Collator(I18n.locale(), {sensitivity:'base', numeric:true});
    const query = settings.query.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
    const search = kit => [kit.id, kit.name, I18n.field(kit,'name'), kit.optionTemplateName]
      .some(value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().includes(query));
    return catalog().filter(kit => search(kit) &&
      (!settings.category || ArtyProducts.categoriesOf(kit).includes(settings.category)) &&
      (!settings.status || productStatus(kit)[0] === settings.status)
    ).sort((a,b) => {
      if (settings.sort === 'price-up') return Number(a.price) - Number(b.price);
      if (settings.sort === 'price-down') return Number(b.price) - Number(a.price);
      if (settings.sort === 'new') return Number(b.id) - Number(a.id);
      return order.compare(I18n.field(a,'name'), I18n.field(b,'name'));
    });
  }

  function listRows() {
    if (!workspace) return;
    const kits = matchingProducts();
    const pageCount = Math.max(1, Math.ceil(kits.length / pageSize));
    settings.page = Math.min(settings.page, pageCount - 1);
    const page = kits.slice(settings.page * pageSize, (settings.page + 1) * pageSize);
    const categoryNames = new Map(allCategories.map(category => [String(category.id), I18n.field(category,'name')]));
    const rows = workspace.querySelector('tbody');
    rows.innerHTML = page.map(kit => {
      const name = I18n.field(kit,'name');
      const [state, status] = productStatus(kit);
      const categories = ArtyProducts.categoriesOf(kit).map(id => categoryNames.get(id)).filter(Boolean);
      const sizes = ArtyProducts.variants(kit).map(option => I18n.field(option,'label'));
      const optionCount = ArtyProducts.options(kit.addOns,'addon').length;
      const link = kit.optionTemplateName && `${kit.optionTemplateName}${kit.optionOverrides?.length ? ' · '+tr('Personnalisé','Overrides') : ''}`;
      return `<tr>
        <td class="pm-check"><input type="checkbox" value="${Number(kit.id)}" data-pick${selected.has(Number(kit.id)) ? ' checked' : ''} aria-label="${attr(tr('Sélectionner','Select')+' '+name)}"></td>
        <td class="pm-product"><div class="pm-product-wrap"><img src="${attr(productImageList(kit)[0])}" width="46" height="46" alt="" loading="lazy">
          <div><button type="button" class="pm-product-name" data-edit="${Number(kit.id)}">${h(name)}</button>${link ? `<small>${h(link)}</small>` : ''}</div></div></td>
        <td class="pm-categories">${h(categories.join(', ') || tr('Sans catégorie','Uncategorized'))}</td>
        <td class="pm-config">${sizes.length ? `<span>${h(sizes.join(' · '))}</span>` : ''}
          <small>${h(optionCount === 1 ? tr('1 option','1 option') : `${optionCount} ${tr('options','options')}`)}</small></td>
        <td class="pm-cost">${h(money(kit.price))}</td><td class="pm-state"><span data-state="${state}">${h(status)}</span></td>
        <td class="pm-edit"><div class="pm-row-actions"><button class="pm-button" type="button" data-edit="${Number(kit.id)}" aria-label="${attr(tr('Modifier','Edit')+' '+name)}">${tr('Modifier','Edit')}</button>
          <button class="pm-button" type="button" data-duplicate="${Number(kit.id)}" aria-label="${attr(tr('Dupliquer','Duplicate')+' '+name)}">${tr('Dupliquer','Duplicate')}</button></div></td>
      </tr>`;
    }).join('') || `<tr class="pm-empty"><td colspan="7">${tr('Aucun produit correspondant.','No matching products.')}</td></tr>`;
    workspace.querySelector('[data-results]').textContent = tr(
      `${kits.length} produit${kits.length === 1 ? '' : 's'}`, `${kits.length} ${kits.length === 1 ? 'product' : 'products'}`
    );
    workspace.querySelector('[data-page]').textContent = `${settings.page+1} / ${pageCount}`;
    workspace.querySelector('[data-prev]').disabled = settings.page === 0;
    workspace.querySelector('[data-next]').disabled = settings.page >= pageCount - 1;
    updateSelection(page);
  }

  function updateSelection(page) {
    const toggle = workspace.querySelector('[data-pick-page]');
    const boxes = [...workspace.querySelectorAll('[data-pick]')];
    const pageCount = page?.length ?? boxes.length;
    const checked = boxes.filter(box => selected.has(Number(box.value))).length;
    toggle.checked = Boolean(pageCount && pageCount === checked);
    toggle.indeterminate = checked > 0 && checked < pageCount;
    toggle.disabled = !pageCount;
    if (selected.size) workspace.querySelector('.pm-bulk-tools').open = true;
    workspace.querySelector('[data-selected]').textContent = selected.size ? tr(`${selected.size} sélectionné(s)`, `${selected.size} selected`) : '';
    workspace.querySelector('[data-clear]').disabled = !selected.size;
  }

  function choiceRow(item = {}) {
    return `<div class="pm-choice" data-choice data-id="${attr(item.id || '')}" data-active="${item.active !== false}">
      <label>${tr('Nom français','French label')}<input data-fr maxlength="80" required value="${attr(item.label || '')}"></label>
      <label>${tr('Nom anglais','English label')}<input data-en maxlength="80" value="${attr(item.translations?.en?.label || '')}"></label>
      <label>${tr('Supplément (CAD)','Price adjustment (CAD)')}<input data-price type="number" min="0" max="10000" step="0.01" required value="${attr(item.priceDelta ?? 0)}"></label>
      <button type="button" class="pm-button" data-remove-choice>${tr('Retirer','Remove')}</button>
    </div>`;
  }

  function choicesHTML(key, label, rows, bulk) {
    return `<fieldset class="pm-choices"><legend>${h(label)}</legend>
      ${bulk ? `<label class="pm-inline"><input type="checkbox" data-use-choices="${key}">${tr('Remplacer les choix actuels','Replace current choices')}</label>` : ''}
      <fieldset class="pm-choice-fields"${bulk ? ' disabled' : ''} aria-label="${attr(label)}">
        <div data-choices="${key}">${rows.map(choiceRow).join('')}</div>
        <button type="button" class="pm-button" data-add-choice="${key}">${tr('Ajouter un choix','Add a choice')}</button>
      </fieldset></fieldset>`;
  }

  function readChoices(host, key, previous = []) {
    return [...host.querySelectorAll(`[data-choices="${key}"] [data-choice]`)].map(row => {
      const prior = previous.find(item => String(item.id) === row.dataset.id);
      return {
        ...prior,
        ...(row.dataset.id ? {id:row.dataset.id} : {}),
        ...(row.dataset.active === 'false' ? {active:false} : {}),
        label:row.querySelector('[data-fr]').value.trim(),
        translations:{en:{...prior?.translations?.en,label:row.querySelector('[data-en]').value.trim()}},
        priceDelta:Number(row.querySelector('[data-price]').value)
      };
    });
  }

  function answerChoices(dialog) {
    dialog.addEventListener('click', event => {
      const add = event.target.closest('[data-add-choice]');
      if (add) {
        const list = dialog.querySelector(`[data-choices="${add.dataset.addChoice}"]`);
        if (list.children.length >= 16) return;
        list.insertAdjacentHTML('beforeend',choiceRow());
        list.lastElementChild.querySelector('input').focus();
      }
      event.target.closest('[data-remove-choice]')?.closest('[data-choice]')?.remove();
      if (add || event.target.closest('[data-remove-choice]')) invalidate();
    });
    dialog.addEventListener('change', event => {
      if (event.target.matches('[data-use-choices]')) {
        event.target.closest('.pm-choices').querySelector('.pm-choice-fields').disabled = !event.target.checked;
      }
    });
  }

  async function request(path, method, data) {
    const response = await artyFetch(path,{method,headers:authH(),...(data ? {body:JSON.stringify(data)} : {})});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || tr('Modifications impossibles.','Could not save changes.'));
    return body;
  }

  function formatChange(key, value) {
    if (value == null || value === '') return '—';
    if (key === 'price') return money(value);
    if (key === 'categoryId' || key === 'categoryIds') {
      return [value].flat().map(id => {
        const category = allCategories.find(row => String(row.id) === String(id));
        return category ? I18n.field(category,'name') : String(id);
      }).join(', ');
    }
    if (key === 'visible') return value ? tr('Visible','Visible') : tr('Masqué','Hidden');
    if (key === 'active') return value ? tr('Actif','Active') : tr('Inactif','Inactive');
    if (key === 'canvasTracingDefault') return defaultLabel(value);
    if (key === 'optionTemplateId') return adminProductTemplates.find(row => String(row.id) === String(value))?.name || String(value);
    if (key === 'optionOverrides') return value.map(item => bulkLabels()[item]).join(', ') || '—';
    if (Array.isArray(value)) return value.map(row =>
      `${I18n.field(row,'label')}${row.priceDelta ? ` + ${money(row.priceDelta)}`:''}${row.active === false ? ` (${tr('inactif','inactive')})`:''}`
    ).join(', ') || '—';
    return String(value);
  }

  function invalidate() {
    pending = null;
    if (!bulkDialog) return;
    bulkDialog.querySelector('[data-apply]').disabled = true;
    bulkDialog.querySelector('[data-preview-results]').replaceChildren();
    bulkDialog.querySelector('[data-message]').textContent = '';
  }

  function openBulk() {
    if (!canEdit()) return;
    invalidate();
    const form = bulkDialog.querySelector('form');
    form.reset();
    form.querySelectorAll('[data-choices]').forEach(list => list.replaceChildren());
    form.querySelectorAll('.pm-choice-fields').forEach(fields => fields.disabled = true);
    form.elements.scope.innerHTML = [
      field('selected',tr(`Sélection actuelle (${selected.size})`,`Current selection (${selected.size})`)),
      field('filtered',tr(`Résultats filtrés (${matchingProducts().length})`,`Filtered results (${matchingProducts().length})`)),
      field('all',tr(`Tous les produits (${catalog().length})`,`All products (${catalog().length})`))
    ].join('');
    form.elements.scope.options[0].disabled = !selected.size;
    form.elements.scope.value = selected.size ? 'selected' : 'filtered';
    bulkDialog.showModal();
  }

  function bulkPayload(form) {
    const values = new FormData(form);
    const patch = {};
    const assign = (key, parse) => {
      const value = values.get(key);
      if (value !== '' && value != null) patch[key] = parse(value);
    };
    assign('price',Number);
    assign('categoryId',Number);
    assign('active',value => value === 'yes');
    assign('visible',value => value === 'yes');
    assign('canvasTracingDefault',String);
    assign('optionTemplateId',value => value === 'unlink' ? null : Number(value));
    const availability = values.get('easelAvailability');
    const price = values.get('easelPrice');
    if (availability || price !== '') {
      patch.easel = {};
      if (availability) patch.easel.available = availability === 'yes';
      if (price !== '') patch.easel.price = Number(price);
    }
    for (const key of ['sizeOptions','addOns']) {
      if (form.querySelector(`[data-use-choices="${key}"]`).checked) patch[key] = readChoices(form,key);
    }
    const scope = values.get('scope');
    const ids = scope === 'selected' ? [...selected] : (scope === 'filtered' ? matchingProducts() : catalog()).map(kit => kit.id);
    return {ids,patch};
  }

  async function previewBulk(event) {
    event.preventDefault();
    invalidate();
    const form = event.currentTarget;
    const requestBody = bulkPayload(form);
    const button = form.querySelector('[data-preview]');
    const message = bulkDialog.querySelector('[data-message]');
    button.disabled = true;
    try {
      const result = await request('/api/admin/kits/bulk/preview','POST',requestBody);
      const now = bulkPayload(form);
      if (!bulkDialog.open || JSON.stringify(requestBody) !== JSON.stringify(now)) return;
      const changed = result.products.filter(product => product.changes.length);
      message.textContent = tr(`${changed.length} sur ${result.products.length} produit(s) à modifier`,
        `${changed.length} of ${result.products.length} products will change`);
      bulkDialog.querySelector('[data-preview-results]').innerHTML = result.products.map(product =>
        `<article><strong>${h(product.name)}</strong>${product.changes.length ? `<ul>${product.changes.map(change =>
          `<li>${h(bulkLabels()[change.field] || change.field)} <span>${h(formatChange(change.field,change.before))} → ${h(formatChange(change.field,change.after))}</span></li>`).join('')}</ul>` :
          `<p>${tr('Aucune modification','No changes')}</p>`}</article>`
      ).join('');
      if (changed.length) {
        pending = {...requestBody,token:result.token};
        form.querySelector('[data-apply]').disabled = false;
      }
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function applyBulk(event) {
    if (!pending) return;
    const button = event.currentTarget;
    button.disabled = true;
    const message = bulkDialog.querySelector('[data-message]');
    try {
      const result = await request('/api/admin/kits/bulk/apply','POST',pending);
      bulkDialog.close();
      selected.clear();
      showToast(tr(`${result.updated} produit(s) mis à jour`,`${result.updated} products updated`),'success');
      await loadAdminData();
    } catch (error) {
      invalidate();
      message.textContent = error.message;
    }
  }

  const noChange = () => field('',tr('Conserver','Keep current'));
  const binary = (yes, no) => noChange()+field('yes',yes)+field('no',no);
  const canvasOptions = () => field('pretraced',defaultLabel('pretraced')) + field('untraced',defaultLabel('untraced'));
  const numberInput = name => `<input type="number" name="${name}" min="0" max="10000" step="0.01">`;

  function createBulkDialog() {
    const dialog = document.createElement('dialog');
    dialog.className = 'pm-dialog';
    dialog.setAttribute('aria-labelledby','pmBulkTitle');
    dialog.innerHTML = `<header><h3 id="pmBulkTitle">${tr('Modification groupée','Bulk edit products')}</h3>
      <button type="button" class="pm-button" data-close>${tr('Fermer','Close')}</button></header>
      <form><div class="pm-fields">
        <label>${tr('Appliquer à','Apply to')}<select name="scope"></select></label>
        <label>${tr('Prix de base (CAD)','Base price (CAD)')}${numberInput('price')}</label>
        <label>${tr('Catégorie','Category')}<select name="categoryId">${noChange()}${categoryOptions()}</select></label>
        <label>${tr('Visibilité','Visibility')}<select name="visible">${binary(tr('Visible','Visible'),tr('Masqué','Hidden'))}</select></label>
        <label>${tr('Statut de vente','Sales status')}<select name="active">${binary(tr('Actif','Active'),tr('Inactif','Inactive'))}</select></label>
        <label>${canvasLabel(tr)}<select name="canvasTracingDefault">${noChange()}${canvasOptions()}</select></label>
        <label>${tr('Disponibilité du chevalet','Easel availability')}<select name="easelAvailability">${binary(tr('Disponible','Available'),tr('Indisponible','Unavailable'))}</select></label>
        <label>${tr('Prix du chevalet (CAD)','Easel price (CAD)')}${numberInput('easelPrice')}</label>
        <label>${tr('Modèle partagé','Shared template')}<select name="optionTemplateId">${noChange()}${field('unlink',tr('Délier et conserver les choix','Unlink and keep choices'))}${templateOptions()}</select></label>
      </div>
      <p class="pm-help">${tr('La toile prétracée est incluse pour le format 11 × 14. Le format 9 × 12 offre les deux choix.',
        'Pre-traced canvas is included with 11 × 14. The 9 × 12 size offers both choices.')}</p>
      ${choicesHTML('sizeOptions',tr('Formats de toile','Canvas sizes'),[],true)}
      ${choicesHTML('addOns',tr('Options autres que les chevalets','Options other than easels'),[],true)}
      <footer><button type="submit" class="pm-button pm-primary" data-preview>${tr('Prévisualiser','Preview changes')}</button>
      <button type="button" class="pm-button pm-accent" data-apply disabled>${tr('Confirmer et appliquer','Confirm and apply')}</button></footer>
      <p data-message role="status"></p><div data-preview-results class="pm-preview"></div></form>`;
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    dialog.querySelector('form').onsubmit = previewBulk;
    dialog.querySelector('form').oninput = invalidate;
    dialog.querySelector('[data-apply]').onclick = applyBulk;
    answerChoices(dialog);
    return dialog;
  }

  function showTemplate(template = {}) {
    if (templateDialog.open) templateDialog.close();
    const linked = catalog().filter(kit => String(kit.optionTemplateId) === String(template.id)).length;
    templateDialog.innerHTML = `<header><h3 id="pmTemplatesTitle">${tr('Modèles d’options','Option templates')}</h3><button type="button" data-close class="pm-button">${tr('Fermer','Close')}</button></header>
      <label>${tr('Choisir un modèle','Choose a template')}<select data-template>${field('',tr('Nouveau modèle','New template'))}${templateOptions(template.id)}</select></label>
      <form><div class="pm-fields">
        <label>${tr('Nom du modèle','Template name')}<input name="name" required maxlength="80" value="${attr(template.name || '')}"></label>
        <label>${canvasLabel(tr)}<select name="canvasTracingDefault">${canvasOptions()}</select></label>
      </div>
      ${choicesHTML('sizeOptions',tr('Formats de toile','Canvas sizes'),template.sizeOptions || [],false)}
      ${choicesHTML('addOns',tr('Accessoires et options','Add-ons and options'),template.addOns || [],false)}
      ${linked ? `<p>${tr(`${linked} produit(s) lié(s) · Les personnalisations sont conservées.`,`${linked} linked products · Overrides are preserved.`)}</p>` : ''}
      <footer><button class="pm-button pm-primary" type="submit">${tr('Enregistrer le modèle','Save template')}</button>
      ${template.id ? `<button type="button" class="pm-button" data-delete>${tr('Supprimer le modèle','Delete template')}</button>` : ''}</footer>
      <p data-template-message role="status"></p></form>`;
    const form = templateDialog.querySelector('form');
    form.elements.canvasTracingDefault.value = template.canvasTracingDefault || 'pretraced';
    templateDialog.querySelector('[data-close]').onclick = () => templateDialog.close();
    templateDialog.querySelector('[data-template]').onchange = event => showTemplate(adminProductTemplates.find(item => String(item.id) === event.target.value));
    const path = '/api/admin/product-templates' + (template.id ? `/${Number(template.id)}` : '');
    const perform = async (method, data) => {
      [...form.querySelectorAll('button')].forEach(button => button.disabled = true);
      try {
        await request(path,method,data);
        templateDialog.close();
        await loadAdminData();
        showToast(tr('Modèles mis à jour','Templates updated'),'success');
      } catch (error) {
        form.querySelector('[data-template-message]').textContent = error.message;
        [...form.querySelectorAll('button')].forEach(button => button.disabled = false);
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      perform(template.id ? 'PUT' : 'POST',{
        name:form.elements.name.value.trim(),
        canvasTracingDefault:form.elements.canvasTracingDefault.value,
        sizeOptions:readChoices(form,'sizeOptions',template.sizeOptions),
        addOns:readChoices(form,'addOns',template.addOns)
      });
    };
    if (template.id) form.querySelector('[data-delete]').onclick = () => {
      if (window.confirm(tr('Supprimer ce modèle? Les produits liés conserveront leurs options actuelles.',
        'Delete this template? Linked products will keep their current options.'))) perform('DELETE');
    };
    templateDialog.showModal();
  }

  function openDuplicate(kit) {
    if (!kit || !canEdit()) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'pm-dialog pm-duplicate';
    dialog.setAttribute('aria-labelledby','pmDuplicateTitle');
    const requestId = crypto.randomUUID();
    const sourceName = I18n.field(kit,'name');
    dialog.innerHTML = `<header><h3 id="pmDuplicateTitle">${tr('Dupliquer un produit','Duplicate product')}</h3>
      <button class="pm-button" type="button" data-close>${tr('Fermer','Close')}</button></header>
      <div class="pm-copy-source"><img src="${attr(productImageList(kit)[0])}" width="52" height="52" alt="">
        <div><small>${tr('Produit d’origine','Copying from')}</small><strong>${h(sourceName)}</strong>
        <span>${h(money(kit.originalPrice ?? kit.price))}</span></div></div>
      <p class="pm-help">${tr('Le nouveau produit reprend les descriptions, les catégories, les options et le stock de cette fiche.',
        'The new product keeps this listing’s descriptions, categories, options and stock.')}</p>
      <form><div class="pm-copy-names">
        <label>${tr('Nouveau nom (FR)','New name (FR)')}<input name="productName" lang="fr" maxlength="160" required autofocus></label>
        <label>${tr('Nom anglais (facultatif)','English name (optional)')}<input name="englishName" lang="en" maxlength="160" aria-describedby="pmEnglishHint"></label>
        <small id="pmEnglishHint">${tr('Laissez le champ anglais vide pour utiliser le même nom dans les deux langues.',
          'Leave the English name blank to use the same name in both languages.')}</small></div>
        <label class="pm-copy-photo">${tr('Nouvelle photo','New photo')}
          <input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/avif" required aria-describedby="pmPhotoHint">
          <small id="pmPhotoHint">JPG, PNG, WebP, AVIF · ${tr('10 Mo max.','10 MB max.')}</small></label>
        <img data-preview-photo hidden alt="${tr('Aperçu de la nouvelle photo','New photo preview')}">
        <p data-message role="status" aria-live="polite"></p>
        <footer><button type="button" class="pm-button" data-close>${tr('Annuler','Cancel')}</button>
        <button class="pm-button pm-primary" type="submit">${tr('Publier le nouveau produit','Publish new product')}</button></footer></form>`;
    workspace.after(dialog);
    const form = dialog.querySelector('form');
    const photo = form.elements.photo;
    const preview = dialog.querySelector('[data-preview-photo]');
    const message = dialog.querySelector('[data-message]');
    let previewUrl, uploadedUrl, submitting = false;
    for (const close of dialog.querySelectorAll('[data-close]')) close.onclick = () => dialog.close();
    dialog.oncancel = event => { if (submitting) event.preventDefault(); };
    dialog.onclose = () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      dialog.remove();
    };
    form.elements.productName.oninput = () => form.elements.productName.setCustomValidity('');
    photo.onchange = () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      const file = photo.files[0];
      const tooLarge = file?.size > 10 * 1024 * 1024;
      photo.setCustomValidity(tooLarge ? tr('Choisissez une photo de 10 Mo ou moins.','Choose a photo of 10 MB or less.') : '');
      uploadedUrl = null;
      previewUrl = file && !tooLarge ? URL.createObjectURL(file) : '';
      preview.hidden = !previewUrl;
      if (previewUrl) preview.src = previewUrl;
      else preview.removeAttribute('src');
      message.textContent = '';
      if (tooLarge) photo.reportValidity();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (submitting) return;
      const file = photo.files[0];
      const name = form.elements.productName.value.trim();
      const englishName = form.elements.englishName.value.trim();
      if (!name) {
        form.elements.productName.setCustomValidity(tr('Entrez un nom de produit.','Enter a product name.'));
        form.elements.productName.reportValidity();
        return;
      }
      submitting = true;
      const controls = dialog.querySelectorAll('button,input');
      controls.forEach(control => control.disabled = true);
      try {
        message.textContent = tr('Publication en cours…','Publishing…');
        uploadedUrl ||= (await uploadAdminProductImage(file)).url;
        const result = await request('/api/admin/kits/'+kit.id+'/duplicate','POST',{name,englishName,image:uploadedUrl,requestId});
        dialog.close();
        Object.assign(settings,{query:'',category:'',status:'',sort:'new',page:0});
        await loadAdminData();
        workspace?.querySelector(`[data-edit="${Number(result.id)}"]`)?.focus();
        showToast(tr('Nouveau produit publié.','New product published.'),'success');
      } catch (error) {
        message.textContent = error.message;
      } finally {
        submitting = false;
        controls.forEach(control => control.disabled = false);
      }
    };
    dialog.showModal();
  }

  function mount(panel) {
    workspace = panel.querySelector('[data-product-workspace]');
    if (!workspace) return;
    const currentIds = new Set(catalog().map(kit => Number(kit.id)));
    for (const id of selected) if (!currentIds.has(id)) selected.delete(id);
    workspace.innerHTML = `<header class="pm-heading"><div><h3>${tr('Catalogue de produits','Product catalog')}</h3><p class="pm-catalog-count">${catalog().length} ${tr('produits au catalogue','products in catalog')}</p></div>
      <div class="pm-controls"><button type="button" class="pm-button" data-templates>${tr('Modèles d’options','Option templates')}</button>
      <button type="button" class="pm-button pm-primary" data-new>${tr('Ajouter un produit','Add product')}</button></div></header>
      <div class="pm-filters">
        <label>${tr('Rechercher','Search')}<input type="search" data-filter="query" value="${attr(settings.query)}"></label>
        <label>${tr('Catégorie','Category')}<select data-filter="category">${field('',tr('Toutes','All'))}${categoryOptions()}</select></label>
        <label>${tr('Statut','Status')}<select data-filter="status">${field('',tr('Tous','All'))}${field('active',tr('En vente','On sale'))}${field('out',tr('Épuisé','Out of stock'))}${field('inactive',tr('Inactif','Inactive'))}${field('hidden',tr('Masqué','Hidden'))}</select></label>
        <label>${tr('Trier par','Sort by')}<select data-filter="sort">${field('name',tr('Nom','Name'))}${field('price-up',tr('Prix croissant','Price low to high'))}${field('price-down',tr('Prix décroissant','Price high to low'))}${field('new',tr('Plus récents','Newest'))}</select></label>
      </div>
      <details class="pm-bulk-tools"><summary>${tr('Actions groupées','Bulk actions')} <span data-selected aria-live="polite"></span></summary>
        <div class="pm-toolbar">
        <button type="button" class="pm-button" data-select-filtered>${tr('Sélectionner les résultats','Select filtered')}</button>
        <button type="button" class="pm-button" data-select-all>${tr('Tout sélectionner','Select all')}</button>
        <button type="button" class="pm-button" data-clear>${tr('Effacer la sélection','Clear selection')}</button>
        <button type="button" class="pm-button pm-primary" data-bulk>${tr('Modifier en groupe','Bulk edit')}</button>
      </div></details>
      <div class="pm-table-scroll"><table class="pm-table"><thead><tr>
        <th scope="col"><input type="checkbox" data-pick-page aria-label="${tr('Sélectionner cette page','Select this page')}"></th>
        <th scope="col">${tr('Produit','Product')}</th><th scope="col">${tr('Catégorie','Category')}</th>
        <th scope="col">${tr('Configuration','Configuration')}</th><th scope="col">${tr('Prix','Price')}</th>
        <th scope="col">${tr('Statut','Status')}</th><th scope="col"><span class="pm-sr-only">${tr('Actions','Actions')}</span></th>
      </tr></thead><tbody></tbody></table></div>
      <footer class="pm-pagination"><span data-results aria-live="polite"></span><div>
        <button type="button" class="pm-button" data-prev aria-label="${tr('Page précédente','Previous page')}">‹</button>
        <span data-page></span><button type="button" class="pm-button" data-next aria-label="${tr('Page suivante','Next page')}">›</button></div></footer>`;
    for (const key of ['category','status','sort']) workspace.querySelector(`[data-filter="${key}"]`).value = settings[key];
    workspace.oninput = event => {
      const key = event.target.dataset.filter;
      if (!key) return;
      settings[key] = event.target.value;
      settings.page = 0;
      listRows();
    };
    workspace.onchange = event => {
      const box = event.target;
      if (box.matches('[data-pick]')) {
        if (box.checked) selected.add(Number(box.value));
        else selected.delete(Number(box.value));
        updateSelection();
      }
      if (box.matches('[data-pick-page]')) {
        for (const item of workspace.querySelectorAll('[data-pick]')) {
          item.checked = box.checked;
          if (box.checked) selected.add(Number(item.value));
          else selected.delete(Number(item.value));
        }
        updateSelection();
      }
    };
    workspace.onclick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.matches('[data-prev]')) settings.page -= 1;
      else if (button.matches('[data-next]')) settings.page += 1;
      else if (button.matches('[data-select-filtered]')) matchingProducts().forEach(kit => selected.add(Number(kit.id)));
      else if (button.matches('[data-select-all]')) catalog().forEach(kit => selected.add(Number(kit.id)));
      else if (button.matches('[data-clear]')) selected.clear();
      else if (button.matches('[data-edit]')) { editKit(Number(button.dataset.edit)); return; }
      else if (button.matches('[data-duplicate]')) { openDuplicate(catalog().find(kit => kit.id === Number(button.dataset.duplicate))); return; }
      else if (button.matches('[data-new]')) { resetKitForm(); showEditor(); return; }
      else if (button.matches('[data-bulk]')) { openBulk(); return; }
      else if (button.matches('[data-templates]')) { showTemplate(); return; }
      else return;
      listRows();
    };
    listRows();
    bulkDialog = createBulkDialog();
    templateDialog = document.createElement('dialog');
    templateDialog.className = 'pm-dialog';
    templateDialog.setAttribute('aria-labelledby','pmTemplatesTitle');
    answerChoices(templateDialog);
    panel.append(bulkDialog,templateDialog);
  }

  function editorHTML() {
    const overrides = [
      ['sizeOptions',tr('Personnaliser les formats','Override sizes')],
      ['addOns',tr('Personnaliser les options','Override add-ons')],
      ['canvasTracingDefault',tr('Personnaliser le choix de toile','Override canvas default')]
    ];
    return `<section data-linked-settings class="admin-product-section">
      <div class="pm-fields"><label>${tr('Modèle d’options partagé','Shared option template')}
        <select id="pmLinkedTemplate">${field('',tr('Configuration indépendante','Independent configuration'))}${templateOptions()}</select></label>
      <label>${canvasLabel(tr)}<select id="pmCanvasDefault">${canvasOptions()}</select></label>
      <label class="pm-inline"><input id="pmProductVisible" type="checkbox" checked>${tr('Visible dans la boutique','Visible in storefront')}</label>
      <label class="pm-inline"><input id="pmProductActive" type="checkbox" checked>${tr('En vente','Available for sale')}</label></div>
      <div id="pmOverrides" class="pm-overrides" hidden>${overrides.map(([key,label]) =>
        `<label class="pm-inline"><input type="checkbox" value="${key}" data-override>${h(label)}</label>`).join('')}</div>
      <p class="pm-help">${tr('11 × 14 : toile prétracée incluse. 9 × 12 : les deux types de toiles sont offerts.',
        '11 × 14 includes a pre-traced canvas. 9 × 12 offers both canvas choices.')}</p>
    </section>`;
  }

  function updateEditor(kit = {}) {
    const settings = document.querySelector('[data-linked-settings]');
    if (!settings) return;
    const selector = document.getElementById('pmLinkedTemplate');
    const canvas = document.getElementById('pmCanvasDefault');
    const overrides = [...settings.querySelectorAll('[data-override]')];
    const fields = {sizeOptions:'pmSizeFields',addOns:'pmAddonFields'};
    selector.value = kit.optionTemplateId || '';
    canvas.value = kit.canvasTracingDefault || 'pretraced';
    document.getElementById('pmProductVisible').checked = kit.visible !== false;
    document.getElementById('pmProductActive').checked = kit.active !== false && kit.enabled !== false;
    for (const box of overrides) box.checked = kit.optionOverrides?.includes(box.value) || false;
    const renderLinked = (refreshInherited = false) => {
      const template = adminProductTemplates.find(row => String(row.id) === selector.value);
      document.getElementById('pmOverrides').hidden = !template;
      for (const box of overrides) {
        const inherit = Boolean(template) && !box.checked;
        if (box.value === 'canvasTracingDefault') {
          canvas.disabled = inherit;
          if (inherit && refreshInherited) canvas.value = template.canvasTracingDefault || 'pretraced';
        } else {
          document.getElementById(fields[box.value]).disabled = inherit;
          if (box.value === 'sizeOptions') document.getElementById('aKitDefaultSize').disabled = inherit;
          if (inherit && refreshInherited) {
            setAdminProductRows(box.value === 'sizeOptions' ? 'sizes' : 'addons',template[box.value] || []);
            if (box.value === 'sizeOptions') renderAdminSizeDefault();
          }
        }
      }
    };
    selector.onchange = () => renderLinked(true);
    for (const box of overrides) box.onchange = () => renderLinked(true);
    renderLinked();
  }

  function editorPayload() {
    const id = document.getElementById('pmLinkedTemplate').value;
    return {
      optionTemplateId:id ? Number(id) : null,
      optionOverrides:[...document.querySelectorAll('[data-override]:checked')].map(input => input.value),
      canvasTracingDefault:document.getElementById('pmCanvasDefault').value,
      visible:document.getElementById('pmProductVisible').checked,
      active:document.getElementById('pmProductActive').checked
    };
  }

  function showEditor() {
    const editor = document.querySelector('#adminKitsPanel .admin-product-editor');
    if (!editor) return;
    if(window.ARTYAdminCatalog)return window.ARTYAdminCatalog.openProduct(editor);
    editor.hidden = false;
    editor.scrollIntoView({block:'start'});
    editor.querySelector('#aKitName')?.focus({preventScroll:true});
  }

  function hideEditor() {
    const editor = document.querySelector('#adminKitsPanel .admin-product-editor');
    if(window.ARTYAdminCatalog)return window.ARTYAdminCatalog.closeProduct(editor);
    if (editor) editor.hidden = true;
  }

  window.ArtyProductAdmin = {mount,editorHTML,updateEditor,editorPayload,showEditor,hideEditor};
})();
