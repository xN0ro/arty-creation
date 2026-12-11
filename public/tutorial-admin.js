(() => {
  'use strict';

  const API = '/api/admin/tutorials';
  const t = (key, values) => safeText(I18n.t(key, values));
  const panel = () => document.getElementById('adminTutorialsPanel');
  const kinds = { technique: 'Technique', difficulty: 'Niveau', audience: 'Public', category: 'Catégorie' };
  const statuses = { draft: 'Brouillon', published: 'Publié' };
  const videoStatuses = { pending: 'En attente', processing: 'En traitement', ready: 'Prête à lire', failed: 'Échec du traitement' };
  const providers = { youtube: 'YouTube', vimeo: 'Vimeo', external: 'Vidéo hébergée (MP4, WebM…)', bunny: 'Bunny Stream', legacy: 'Source vidéo existante' };
  const standardProviders = Object.fromEntries(Object.entries(providers).filter(([key]) => key !== 'legacy'));
  const videoFields = ['provider', 'videoStatus', 'externalId', 'playbackRef', 'durationSeconds', 'bunnyThumbnailUrl', 'bunnyVideoTitle'];
  const videoLanguages = { fr: 'Français', en: 'Anglais' };
  const fields = {
    title: ['Titre', 180], description: ['Description', 6000], keywords: ['Mots-clés', 1000],
    tags: ['Étiquettes (séparées par des virgules)', 1000], materials: ['Matériel requis (un élément par ligne)', 4000],
    steps: ['Instructions (une étape par ligne)', 12000]
  };
  let catalog;
  let screen = 'list';
  let query = { q: '', status: '', option: '', page: 1 };
  let editor;
  let taxon;
  let operation = 0;
  let debounce;
  let listRequest;
  let locked = false;
  let disposeBunny;

  async function request(path = '', method = 'GET', body, signal) {
    const response = await artyFetch(API + path, {
      method, headers: authH(), cache: 'no-store', signal,
      ...(body && { body: JSON.stringify(body) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || I18n.t('Impossible de terminer cette action.'));
      error.status = response.status;
      error.localized = true;
      throw error;
    }
    return data;
  }

  const path = id => '/' + encodeURIComponent(id);
  const optionName = item => I18n.field(item, 'label');
  const selected = (value, option) => value === option ? 'selected' : '';
  const labels = (map, value) => Object.entries(map).map(([key, label]) => [key, I18n.t(label)]).map(([key, label]) =>
    `<option value="${safeAttr(key)}" ${selected(value, key)}>${safeText(label)}</option>`).join('');
  const choice = (value, label, chosen) => `<option value="${safeAttr(value)}" ${selected(chosen, value)}>${safeText(label)}</option>`;
  const control = (name, label, options, extra = '') => `<label class="learn-field">${t(label)}<select name="${safeAttr(name)}" ${extra}>${options}</select></label>`;
  const button = (label, action, options = {}) =>
    `<button type="button" class="learn-button learn-button-${options.style || 'light'}" data-learn-admin="${safeAttr(action)}"
      ${options.id ? `data-id="${safeAttr(options.id)}"` : ''} ${options.disabled ? 'disabled' : ''}>${t(label)}</button>`;

  function notify(text, error = false) {
    const node = panel()?.querySelector('[data-admin-tutorial-status]');
    if (!node) return;
    node.textContent = text;
    node.dataset.error = String(error);
  }

  function view(title, body) {
    window.ArtyLearning?.stopPlayer(panel());
    disposeBunny?.();
    disposeBunny = null;
    panel().innerHTML = `<div class="tutorial-admin admin-form-card">
      <header><h2>${t(title)}</h2><nav aria-label="${t('Gestion des tutoriels')}">
        ${button('Tutoriels', 'list')}${button('Catégories et filtres', 'options')}${button('Nouveau tutoriel', 'new', { style: 'primary' })}
      </nav></header>
      <p class="learn-admin-status" data-admin-tutorial-status role="status"></p>
      ${body}</div>`;
  }

  function listRows() {
    const total = new Intl.NumberFormat(I18n.locale()).format(catalog.total);
    const items = catalog.items.map(item => `<article class="learn-admin-row"><div class="learn-admin-row-info">${item.thumbnailUrl ? `<img src="${safeAttr(item.thumbnailUrl)}" alt="" loading="lazy">` : ''}<div>
        <h3>${safeText(item.title)} ${item.featured ? `<span class="learn-badge">${t('À la une')}</span>` : ''}</h3>
        <p>${t(statuses[item.status])} · ${t(videoStatuses[item.videoStatus])} ${item.videoLanguages?.length ? ' · ' + item.videoLanguages.map(code => t(videoLanguages[code])).join(' / ') : ''}</p></div></div>
      <div class="learn-admin-actions">
        ${button('Modifier', 'edit', { id: item.id })}${button('Aperçu', 'preview', { id: item.id })}
        ${button('Dupliquer', 'duplicate', { id: item.id })}
        ${button('Monter', 'up', { id: item.id, disabled: !item.canMoveUp })}
        ${button('Descendre', 'down', { id: item.id, disabled: !item.canMoveDown })}
        ${button('Supprimer', 'delete', { id: item.id, style: 'danger' })}
      </div></article>`).join('');
    return `<p>${t(catalog.total === 1 ? '{0} tutoriel' : '{0} tutoriels', [total])}</p>
      <div class="learn-admin-list">${items || `<p class="learn-message">${t('Aucun résultat')}</p>`}</div>
      ${catalog.pages > 1 ? `<nav class="learn-pagination" aria-label="${t('Pages des tutoriels')}">
        ${button('Précédent', 'page', { id: String(catalog.page - 1), disabled: catalog.page <= 1 })}
        <span>${t('Page {0} sur {1}', [catalog.page, catalog.pages])}</span>
        ${button('Suivant', 'page', { id: String(catalog.page + 1), disabled: catalog.page >= catalog.pages })}
      </nav>` : ''}`;
  }

  function renderList() {
    view('Gestion des tutoriels', `<form class="learn-admin-filter" data-admin-list-filters role="search">
      <label class="learn-field">${t('Rechercher des tutoriels')}<input name="q" type="search" maxlength="180" value="${safeAttr(query.q)}"></label>
      ${control('status', 'Statut', choice('', I18n.t('Tous les choix'), query.status) + labels(statuses, query.status))}
      ${control('option', 'Filtre', choice('', I18n.t('Tous les choix'), query.option) + catalog.options.filter(item => !item.parentId).map(item => choice(item.id, optionName(item), query.option)).join(''))}
    </form><div data-admin-tutorial-rows>${listRows()}</div>`);
  }

  async function loadList({ full = false, message = '' } = {}) {
    const version = ++operation;
    screen = 'list';
    editor = null;
    listRequest?.abort();
    listRequest = new AbortController();
    if (full && !panel().querySelector('[data-admin-tutorial-rows]')) view('Gestion des tutoriels', '');
    notify(I18n.t('Chargement…'));
    try {
      catalog = await request('?' + new URLSearchParams(query), 'GET', undefined, listRequest.signal);
      if (version !== operation) return;
      if (full || !panel().querySelector('[data-admin-tutorial-rows]')) renderList();
      else panel().querySelector('[data-admin-tutorial-rows]').innerHTML = listRows();
      notify(message);
    } catch (error) {
      if (error.name !== 'AbortError' && version === operation) notify(error.message, true);
    }
  }

  function typeField(record, key, label, max, language) {
    const value = language === 'en' ? record.translations?.en?.[key] : record[key];
    const name = `${language}-${key}`;
    const attrs = `name="${name}" maxlength="${max}" lang="${language}"`;
    const field = ['title', 'keywords', 'tags'].includes(key)
      ? `<input ${attrs} value="${safeAttr(value)}" ${key === 'title' && language === 'fr' ? 'required' : ''}>`
      : `<textarea ${attrs}>${safeText(value)}</textarea>`;
    return `<label class="learn-field">${t(label)}${field}</label>`;
  }

  function renderEditor(record) {
    screen = 'editor';
    editor = record;
    const group = (title, body) => `<fieldset class="learn-admin-group"><legend>${t(title)}</legend>${body}</fieldset>`;
    const language = code => Object.entries(fields).map(([key, [label, limit]]) => typeField(record, key, label, limit, code)).join('');
    const input = (key, label, attributes, data = record, prefix = '') =>
      `<label class="learn-field">${t(label)}<input name="${prefix + key}" value="${safeAttr(data[key])}" ${attributes}></label>`;
    const optionIds = new Set(record.optionIds || []);
    const kitIds = new Set(record.kitIds || []);
    const family = kind => catalog.options.filter(item => item.kind === kind && !item.parentId).map(item => {
      const hasOption = optionIds.has(item.id) || catalog.options.some(child => child.parentId === item.id && optionIds.has(child.id));
      return choice(item.id, optionName(item), hasOption ? item.id : '');
    }).join('');
    const alternate = record.alternateVideo;
    const alternateLang = alternate?.language || (record.videoLanguages?.[0] === 'en' ? 'fr' : 'en');
    const video = (data, prefix = '') => `
      <div class="learn-bunny-toolbar">
        <div class="learn-admin-actions">
          <button type="button" class="learn-button learn-button-primary" data-bunny-open="browse" data-bunny-part="${prefix}">${t('Choisir dans Bunny Stream')}</button>
          <button type="button" class="learn-button learn-button-light" data-bunny-open="upload" data-bunny-part="${prefix}">${t('Téléverser une vidéo')}</button>
        </div>
        <div class="learn-bunny-summary" data-bunny-summary="${prefix}" hidden></div>
      </div>
      ${['bunnyThumbnailUrl', 'bunnyVideoTitle'].map(name =>
        `<input type="hidden" name="${prefix + name}" value="${safeAttr(data[name])}">`).join('')}
      <details class="learn-bunny-manual" ${data.playbackRef && (data.provider !== 'bunny' || !data.bunnyVideoTitle) ? 'open' : ''}>
        <summary>${t('Configuration vidéo avancée')}</summary>
        <div class="learn-bunny-manual-fields">
          <p class="learn-admin-help">${t('Pour YouTube ou Vimeo, saisissez un identifiant ou une URL. Pour une vidéo hébergée ou Bunny Stream, saisissez l’URL de lecture.')}</p>
          ${control(prefix + 'provider', 'Fournisseur vidéo', labels(data.provider === 'legacy' ? providers : standardProviders, data.provider || 'bunny'))}
          ${control(prefix + 'videoStatus', 'État de la vidéo', labels(videoStatuses, data.videoStatus || 'pending'))}
          ${input('externalId', 'Identifiant vidéo externe', 'maxlength="160"', data, prefix)}
          ${input('playbackRef', 'Référence de lecture (URL)', 'maxlength="2048"', data, prefix)}
          ${input('durationSeconds', 'Durée (secondes)', 'type="number" min="1" max="259200"', data, prefix)}
        </div>
      </details>`;
    view(record.id ? 'Modifier le tutoriel' : 'Nouveau tutoriel', `<form class="learn-admin-form" data-admin-tutorial-form>
      <div class="learn-admin-actions"><span class="learn-badge">${t(statuses[record.status] || statuses.draft)}</span>
        ${record.id ? button('Aperçu enregistré', 'preview', { id: record.id }) : ''}
        ${button('Retour aux tutoriels', 'list')}</div>
      <div class="learn-admin-editor-heading"><p>${t('Un tutoriel, plusieurs langues')}</p><small>${t('Utilisez une miniature commune et choisissez les vidéos de chaque version. Les visiteurs pourront changer de langue pendant le tutoriel.')}</small></div>
      ${group('Vidéo principale (partie 1)', video(record))}
      <label class="learn-admin-part-toggle"><input name="hasPartTwo" type="checkbox" aria-controls="learnAdminPartTwo" ${record.partTwo ? 'checked' : ''}>
        <span>${t('Ajouter une deuxième vidéo (partie 2)')}</span></label>
      <fieldset class="learn-admin-group" id="learnAdminPartTwo" ${record.partTwo ? '' : 'hidden disabled'}><legend>${t('Partie {0}', [2])}</legend>
        ${video(record.partTwo || {}, 'partTwo-')}
      </fieldset>
      <label class="learn-admin-part-toggle learn-variant-toggle"><input name="hasAlternate" type="checkbox" aria-controls="learnAdminAlternate" ${alternate ? 'checked' : ''}>
        <span>${t('Ajouter une version dans une autre langue')}</span></label>
      <fieldset class="learn-admin-group learn-variant-group" id="learnAdminAlternate" ${alternate ? '' : 'hidden disabled'}>
        <legend>${t('Deuxième version linguistique')}</legend>
        ${control('alternateLanguage', 'Langue de la deuxième version', labels(videoLanguages, alternateLang))}
        <p class="learn-admin-help">${t('La vidéo principale utilisera automatiquement l’autre langue.')}</p>
        ${video(alternate || {}, 'alternate-')}
        <label class="learn-admin-part-toggle"><input name="hasAlternatePartTwo" type="checkbox" aria-controls="learnAdminAlternatePartTwo" ${alternate?.partTwo ? 'checked' : ''}><span>${t('Ajouter une deuxième vidéo (partie 2)')}</span></label>
        <fieldset class="learn-admin-group learn-variant-part" id="learnAdminAlternatePartTwo" ${alternate?.partTwo ? '' : 'hidden disabled'}><legend>${t('Partie {0}', [2])}</legend>
          ${video(alternate?.partTwo || {}, 'alternatePartTwo-')}
        </fieldset>
      </fieldset>
      ${group('Langue et miniature', [
        `<div role="group" aria-label="${t('Langue de la vidéo')}" class="learn-admin-languages" data-primary-language-controls ${alternate ? 'hidden' : ''}>
          <span>${t('Langue de la vidéo')}</span>
          ${Object.entries(videoLanguages).map(([code, label]) => `<label><input type="checkbox" name="videoLanguages" value="${code}" ${record.videoLanguages?.includes(code) ? 'checked' : ''}> ${t(label)}</label>`).join('')}
        </div>`,
        input('thumbnailUrl', 'URL de la miniature personnalisée', 'maxlength="2048"'),
        control('thumbnailKit', 'Choisir une image de kit', choice('', I18n.t('Choisir une image'), '') + catalog.kits.filter(kit => kit.image).map(kit => choice(kit.image, kit.name, '')).join('')),
        `<label class="learn-field">${t('Téléverser une miniature')}<input name="thumbnailFile" type="file" accept="image/jpeg,image/png,image/webp,image/avif"></label>
          <img class="learn-thumb-preview" data-admin-tutorial-thumb alt="" hidden>`,
        `<p class="learn-admin-help">${t('Sans miniature personnalisée, la miniature de Bunny Stream est utilisée.')}</p>`
      ].join(''))}
      ${group('Français', language('fr'))}
      ${group('Anglais', language('en'))}
      ${group('Filtres et kits', [
        control('difficulty', 'Niveau', choice('', I18n.t('Non précisé'), '') + family('difficulty')),
        control('technique', 'Techniques', family('technique'), 'multiple'),
        control('audience', 'Public', family('audience'), 'multiple'),
        control('category', 'Catégories', family('category'), 'multiple'),
        control('kitIds', 'Kits associés', catalog.kits.map(kit => choice(kit.id, kit.name, kitIds.has(kit.id) ? kit.id : '')).join(''), 'multiple'),
        `<label class="learn-field learn-featured-check"><span>${t('Afficher à la une')}</span><input type="checkbox" name="featured" ${record.featured ? 'checked' : ''}></label>`
      ].join(''))}
      <div class="learn-admin-actions">
        ${record.status !== 'published'
          ? `<button type="submit" data-status="draft" class="learn-button learn-button-light">${t('Enregistrer le brouillon')}</button>
             <button type="submit" data-status="published" class="learn-button learn-button-primary">${t('Publier')}</button>`
          : `<button type="submit" data-status="published" class="learn-button learn-button-primary">${t('Enregistrer les modifications')}</button>
             <button type="submit" data-status="draft" class="learn-button learn-button-light">${t('Dépublier')}</button>`}
      </div></form>`);
    const form = panel().querySelector('[data-admin-tutorial-form]');
    disposeBunny = window.ArtyTutorialBunny?.mount(form, { request, thumbnailChanged: updateThumb });
    updateThumb();
  }

  function updateThumb() {
    const form = panel().querySelector('[data-admin-tutorial-form]');
    if (!form) return;
    const fields = form.elements;
    const value = fields.thumbnailUrl.value.trim() || fields.bunnyThumbnailUrl.value ||
      (fields.hasAlternate.checked ? fields['alternate-bunnyThumbnailUrl'].value : '') ||
      (fields.hasPartTwo.checked ? fields['partTwo-bunnyThumbnailUrl'].value : '');
    const img = panel().querySelector('[data-admin-tutorial-thumb]');
    let valid = false;
    try {
      const parsed = new URL(value, location.origin);
      valid = Boolean(value) && ['https:', 'http:'].includes(parsed.protocol) && !parsed.password && !parsed.username;
    } catch {}
    if (valid) img.src = value;
    else img.removeAttribute('src');
    img.hidden = !valid;
  }

  function capture(form, status) {
    const values = new FormData(form);
    const value = name => values.get(name) || '';
    const fr = Object.fromEntries(Object.keys(fields).map(key => [key, value('fr-' + key)]));
    const en = Object.fromEntries(Object.keys(fields).map(key => [key, value('en-' + key)]));
    const categories = values.getAll('category');
    const legacyOptions = catalog.options.filter(option => categories.includes(option.parentId) && editor.optionIds?.includes(option.id));
    const optionIds = [...values.getAll('technique'), ...values.getAll('audience'), ...categories, ...legacyOptions.map(option => option.id), value('difficulty')].filter(Boolean);
    const readVideo = (prefix = '') => Object.fromEntries(videoFields.map(name => [name, value(prefix + name)]));
    return {
      ...editor, ...fr, ...readVideo(), thumbnailUrl: value('thumbnailUrl'), translations: { en }, optionIds, kitIds: values.getAll('kitIds'),
      videoLanguages: values.has('hasAlternate') ? [value('alternateLanguage') === 'fr' ? 'en' : 'fr'] : values.getAll('videoLanguages'),
      partTwo: values.has('hasPartTwo') ? readVideo('partTwo-') : null,
      alternateVideo: values.has('hasAlternate') ? { ...readVideo('alternate-'), language: value('alternateLanguage'),
        partTwo: values.has('hasAlternatePartTwo') ? readVideo('alternatePartTwo-') : null } : null,
      status, featured: values.has('featured')
    };
  }

  function renderOptions(record = {}) {
    screen = 'options';
    taxon = record;
    const options = catalog.options.slice().sort((a,b) => a.kind.localeCompare(b.kind) || optionName(a).localeCompare(optionName(b), I18n.language()));
    const rows = options.map(item => {
      const parent = options.find(option => option.id === item.parentId);
      return `<article class="learn-admin-row"><div><h3>${safeText(optionName(item))}</h3>
      <p>${t(kinds[item.kind])}${parent ? ' · ' + safeText(optionName(parent)) : ''}</p></div>
        <div class="learn-admin-actions">${button('Modifier', 'edit-option', { id: item.id })}
          ${button('Supprimer', 'delete-option', { id: item.id, style: 'danger' })}</div></article>`;
    }).join('');
    view('Catégories et filtres', `<form class="learn-admin-form" data-admin-option-form>
      <fieldset class="learn-admin-group"><legend>${t(record.id ? 'Modifier un filtre' : 'Ajouter un filtre')}</legend>
        ${control('kind', 'Type de filtre', labels(kinds, record.kind || 'category'))}
        <label class="learn-field">${t('Libellé français')}<input name="label" required lang="fr" maxlength="90" value="${safeAttr(record.label)}"></label>
        <label class="learn-field">${t('Libellé anglais')}<input name="labelEn" required lang="en" maxlength="90" value="${safeAttr(record.translations?.en?.label)}"></label>
      </fieldset><div class="learn-admin-actions"><button type="submit" class="learn-button learn-button-primary">${t('Enregistrer')}</button>
        ${record.id ? button('Annuler', 'options') : ''}</div>
      </form><div class="learn-admin-list">${rows}</div>`);
  }

  async function refreshOptions() {
    catalog = await request();
    renderOptions();
  }

  function stopPreview() {
    window.ArtyLearning?.stopPlayer(panel());
    disposeBunny?.();
    disposeBunny = null;
  }

  async function open() {
    if (currentUser?.role !== 'admin' || !panel()) return;
    const current = panel().querySelector('[data-admin-tutorial-form]');
    if (screen === 'editor' && current && catalog) renderEditor(capture(current, editor.status || 'draft'));
    else if (screen === 'options' && catalog) renderOptions(taxon);
    else await loadList({ full: true });
  }

  function confirmed(key) { return window.confirm(I18n.t(key)); }

  async function clickAction(event) {
    const trigger = event.target.closest('[data-learn-admin]');
    if (!trigger || locked) return;
    const id = trigger.dataset.id;
    const action = trigger.dataset.learnAdmin;
    clearTimeout(debounce);
    listRequest?.abort();
    operation++;
    try {
      locked = true;
      if (action === 'list') await loadList({ full: true });
      else if (action === 'options') await refreshOptions();
      else if (action === 'edit-option') renderOptions(catalog.options.find(item => item.id === id));
      else if (action === 'delete-option' && confirmed('Supprimer ce filtre ?')) {
        await request('/options' + path(id), 'DELETE');
        await refreshOptions();
        notify(I18n.t('Filtre supprimé.'));
      } else if (action === 'new') {
        catalog ||= await request();
        renderEditor({});
      } else if (action === 'edit') renderEditor(await request(path(id)));
      else if (action === 'preview') {
        const item = await request(path(id) + '/preview');
        screen = 'preview';
        view('Aperçu du tutoriel', `<div class="learn-admin-actions">${button('Modifier le tutoriel', 'edit', { id })}${button('Retour aux tutoriels', 'list')}</div>
          <div data-admin-lesson-preview>${window.ArtyLearning.detailContent(item, { preview: true })}</div>`);
        window.ArtyLearning.attachPlayer(panel(), item);
      } else if (action === 'duplicate') {
        renderEditor(await request(path(id) + '/duplicate', 'POST', {}));
        notify(I18n.t('Copie enregistrée comme brouillon.'));
      } else if (action === 'delete' && confirmed('Supprimer définitivement ce tutoriel ?')) {
        await request(path(id), 'DELETE');
        await loadList({ full: true, message: I18n.t('Tutoriel supprimé.') });
      } else if (action === 'up' || action === 'down') {
        await request(path(id) + '/move', 'POST', { direction: action });
        await loadList({ message: I18n.t('Ordre mis à jour.') });
      } else if (action === 'page') {
        query.page = id;
        await loadList();
      }
    } catch (error) {
      notify(error.message, true);
    } finally {
      locked = false;
    }
  }

  async function submit(event) {
    const form = event.target;
    if (form.matches('[data-admin-list-filters]')) {
      event.preventDefault();
      clearTimeout(debounce);
      await loadList();
      return;
    }
    if (!form.matches('[data-admin-tutorial-form], [data-admin-option-form]')) return;
    event.preventDefault();
    if (locked) return;
    try {
      if (form.matches('[data-admin-tutorial-form]')) {
        const status = event.submitter?.dataset.status || editor.status || 'draft';
        if (editor.status === 'published' && status === 'draft' && !confirmed('Dépublier ce tutoriel ?')) return;
        if (editor.status !== 'published' && status === 'published' && !confirmed('Publier ce tutoriel ?')) return;
        locked = true;
        const payload = capture(form, status);
        const published = editor.status === 'published';
        renderEditor(await request(editor.id ? path(editor.id) : '', editor.id ? 'PUT' : 'POST', payload));
        const message = published
          ? (status === 'published' ? 'Tutoriel enregistré.' : 'Dépublié.')
          : (status === 'published' ? 'Tutoriel publié.' : 'Brouillon enregistré.');
        notify(I18n.t(message));
      } else {
        locked = true;
        const values = new FormData(form);
        await request('/options' + (taxon.id ? path(taxon.id) : ''), taxon.id ? 'PUT' : 'POST', {
          label: values.get('label'), kind: values.get('kind'), parentId: values.get('kind') === 'category' ? taxon.parentId || '' : '',
          translations: { en: { label: values.get('labelEn') } }
        });
        await refreshOptions();
        notify(I18n.t('Filtre enregistré.'));
      }
    } catch (error) {
      notify(error.message, true);
    } finally {
      locked = false;
    }
  }

  async function upload(form, file) {
    if (locked || !file) return;
    if (file.size > 10 * 1024 * 1024) return notify(I18n.t('L’image doit faire moins de 10 Mo'), true);
    locked = true;
    notify(I18n.t('Téléversement…'));
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error(I18n.t('Impossible de lire ce fichier.')));
        reader.readAsDataURL(file);
      });
      const result = await request('/thumbnail', 'POST', { dataUrl, fileName: file.name });
      if (form.isConnected) {
        form.elements.thumbnailUrl.value = result.url;
        updateThumb();
        notify(I18n.t('Miniature téléversée.'));
      }
    } catch (error) {
      notify(error.message, true);
    } finally {
      locked = false;
      if (form.isConnected) form.elements.thumbnailFile.value = '';
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const target = panel();
    if (!target) return;
    target.addEventListener('click', clickAction);
    target.addEventListener('submit', submit);
    target.addEventListener('input', ({ target: field }) => {
      if (field.form?.matches('[data-admin-list-filters]') && field.name === 'q') {
        query.q = field.value;
        query.page = 1;
        clearTimeout(debounce);
        debounce = setTimeout(loadList, 250);
      }
    });
    target.addEventListener('change', ({ target: field }) => {
      const form = field.form;
      if (form?.matches('[data-admin-list-filters]') && ['status', 'option'].includes(field.name)) {
        query[field.name] = field.value;
        query.page = 1;
        clearTimeout(debounce);
        loadList();
      } else if (form?.matches('[data-admin-tutorial-form]')) {
        if (field.name === 'hasPartTwo') {
          const fields = form.querySelector('#learnAdminPartTwo');
          fields.hidden = fields.disabled = !field.checked;
        }
        if (field.name === 'hasAlternate') {
          const alternate = form.querySelector('#learnAdminAlternate');
          alternate.hidden = alternate.disabled = !field.checked;
          form.querySelector('[data-primary-language-controls]').hidden = field.checked;
          updateThumb();
        }
        if (field.name === 'hasAlternatePartTwo') {
          const part = form.querySelector('#learnAdminAlternatePartTwo');
          part.hidden = part.disabled = !field.checked;
        }
        if (field.name === 'thumbnailFile') upload(form, field.files[0]);
        if (field.name === 'thumbnailUrl') updateThumb();
        if (field.name === 'thumbnailKit' && field.value) {
          form.elements.thumbnailUrl.value = field.value;
          updateThumb();
        }
      }
    });
  });
  window.ArtyTutorialAdmin = { open, stopPreview };
})();
