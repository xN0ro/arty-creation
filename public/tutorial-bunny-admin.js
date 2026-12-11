(() => {
  'use strict';

  const t = (key, values) => safeText(I18n.t(key, values));
  const localizedStatus = { pending: 'En attente', processing: 'En traitement', ready: 'Prête à lire', failed: 'Échec du traitement' };
  const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const parts = ['', 'partTwo-', 'alternate-', 'alternatePartTwo-'];
  const idPath = id => '/bunny/videos/' + encodeURIComponent(id);

  function duration(seconds) {
    if (!seconds) return '';
    const s = Math.floor(seconds);
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].slice(s >= 3600 ? 0 : 1)
      .map((value, i) => i ? String(value).padStart(2, '0') : value).join(':');
  }

  function stateLabel(video) {
    const label = I18n.t(localizedStatus[video.status] || 'En attente');
    return video.status === 'processing' && video.encodeProgress != null ? label + ' · ' + video.encodeProgress + '%' : label;
  }

  function storedLocation(id, value) {
    try {
      const key = 'arty-bunny-resume-' + id;
      if (value === undefined) return localStorage.getItem(key) || '';
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch {}
    return '';
  }

  function mount(form, { request, thumbnailChanged }) {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const tus = window.ArtyBunnyTus;
    const field = (part, name) => form.elements[part + name];
    const summary = part => [...form.querySelectorAll('[data-bunny-summary]')].find(node => node.dataset.bunnySummary === part);
    const watches = new Map();
    const knownHashes = new WeakMap();
    let settings;
    let target = '';
    let selectedFile;
    let controller;
    let listController;
    let browserRows = new Map();
    let listPage = 1;
    let searchTimer;
    let openButton;
    let savedSelection;
    let mode = 'browse';

    const dialog = document.createElement('dialog');
    dialog.className = 'learn-bunny-dialog';
    dialog.setAttribute('aria-labelledby', 'learnBunnyTitle');
    dialog.innerHTML = `
      <header class="learn-bunny-heading"><h2 id="learnBunnyTitle">${t('Vidéothèque Bunny Stream')}</h2>
        <button type="button" class="learn-icon-button" data-bunny-action="close" aria-label="${t('Fermer')}">×</button></header>
      <div class="learn-bunny-tabs" role="group" aria-label="${t('Vidéothèque Bunny Stream')}">
        <button type="button" class="learn-button learn-button-light" aria-pressed="true" data-bunny-action="browse">${t('Choisir une vidéo')}</button>
        <button type="button" class="learn-button learn-button-light" aria-pressed="false" data-bunny-action="upload">${t('Téléverser une vidéo')}</button>
      </div><p class="learn-bunny-status" role="status" data-bunny-feedback></p>
      <section data-bunny-view="browse">
        <form class="learn-bunny-search" role="search">
          <label class="learn-field">${t('Rechercher dans la vidéothèque')}<input name="q" type="search" maxlength="120"></label>
          <button type="submit" class="learn-button learn-button-primary">${t('Rechercher')}</button>
        </form><div data-bunny-preview hidden></div><div class="learn-bunny-videos" data-bunny-videos></div>
        <div class="learn-pagination" data-bunny-pages></div>
      </section>
      <section data-bunny-view="upload" hidden>
        <label class="learn-bunny-drop" data-bunny-drop>
          <input type="file" accept="${safeAttr(tus.accept)}" name="bunnyFile">
          <strong>${t('Déposez un fichier vidéo ici')}</strong>
          <span>${t('Choisir un fichier vidéo')}</span>
        </label>
        <p data-bunny-filename></p>
        <progress data-bunny-progress max="100" value="0" aria-label="${t('Progression du téléversement')}" hidden></progress>
        <div class="learn-admin-actions learn-bunny-upload-actions">
          <button type="button" class="learn-button learn-button-primary" data-bunny-action="start" disabled>${t('Démarrer le téléversement')}</button>
          <button type="button" class="learn-button learn-button-light" data-bunny-action="cancel" hidden>${t('Interrompre le téléversement')}</button>
          <button type="button" class="learn-button learn-button-light" data-bunny-action="close">${t('Retour au tutoriel')}</button>
        </div>
      </section>`;
    form.after(dialog);
    const get = selector => dialog.querySelector(selector);
    const search = get('input[name=q]');
    const picker = get('input[name=bunnyFile]');
    const bar = get('[data-bunny-progress]');
    const start = get('[data-bunny-action=start]');
    const cancel = get('[data-bunny-action=cancel]');
    const drop = get('[data-bunny-drop]');

    function feedback(message, error = false) {
      const node = get('[data-bunny-feedback]');
      node.textContent = message;
      node.dataset.error = String(error);
    }

    function showSummary(part, video) {
      const node = summary(part);
      if (!node) return;
      node.innerHTML = `${video.thumbnailUrl ? `<img alt="" loading="lazy" src="${safeAttr(video.thumbnailUrl)}">` : ''}
        <span><strong>${safeText(video.title || video.id)}</strong><small>${safeText([stateLabel(video), duration(video.durationSeconds)].filter(Boolean).join(' · '))}</small></span>`;
      node.hidden = false;
    }

    function apply(part, video) {
      const values = {
        provider: 'bunny', externalId: video.id, playbackRef: video.playbackUrl, durationSeconds: video.durationSeconds ?? '',
        videoStatus: video.status, bunnyThumbnailUrl: video.thumbnailUrl, bunnyVideoTitle: video.title
      };
      for (const [name, value] of Object.entries(values)) field(part, name).value = value;
      showSummary(part, video);
      thumbnailChanged();
      watch(part, video);
    }

    function watch(part, video) {
      clearTimeout(watches.get(part));
      if (['ready', 'failed'].includes(video.status) || signal.aborted) return;
      watches.set(part, setTimeout(async () => {
        if (signal.aborted || field(part, 'externalId').value !== video.id || field(part, 'provider').value !== 'bunny') return;
        if (field(part, 'externalId').closest('fieldset')?.disabled) return;
        try {
          const latest = await request(idPath(video.id), 'GET', undefined, signal);
          if (field(part, 'externalId').value !== video.id || field(part, 'provider').value !== 'bunny') return;
          // Manual embed parameters survive polling and saved previews.
          latest.playbackUrl = field(part, 'playbackRef').value || latest.playbackUrl;
          apply(part, latest);
          if (dialog.open && mode === 'upload' && savedSelection?.id === latest.id) feedback(stateLabel(latest));
        } catch (error) {
          if (!signal.aborted && ![400, 404].includes(error.status)) watch(part, video);
        }
      }, 8000));
    }

    function stopPreview() {
      const preview = get('[data-bunny-preview]');
      preview.replaceChildren();
      preview.hidden = true;
    }

    async function list(page = 1) {
      if (mode !== 'browse') return;
      listController?.abort();
      listController = new AbortController();
      const current = listController.signal;
      const rows = get('[data-bunny-videos]');
      const pages = get('[data-bunny-pages]');
      rows.setAttribute('aria-busy', 'true');
      pages.replaceChildren();
      browserRows.clear();
      stopPreview();
      feedback(I18n.t('Chargement…'));
      try {
        const result = await request('/bunny/videos?' + new URLSearchParams({ q: search.value, page }), 'GET', undefined, current);
        if (current.aborted || signal.aborted) return;
        listPage = result.page;
        browserRows = new Map(result.items.map(video => [video.id, video]));
        rows.innerHTML = result.items.length ? result.items.map(video => `
          <article class="learn-bunny-card">
            <div class="learn-bunny-cover">${video.thumbnailUrl ? `<img src="${safeAttr(video.thumbnailUrl)}" alt="" loading="lazy">` : ''}</div>
            <div class="learn-bunny-card-body"><h3>${safeText(video.title || video.id)}</h3>
              <p>${safeText([stateLabel(video), duration(video.durationSeconds)].filter(Boolean).join(' · '))}</p>
              <div class="learn-admin-actions">
                <button type="button" class="learn-button learn-button-light" data-bunny-action="preview" data-id="${video.id}" ${video.status === 'ready' ? '' : 'disabled'}>${t('Aperçu')}</button>
                <button type="button" class="learn-button learn-button-primary" data-bunny-action="choose" data-id="${video.id}">${t('Utiliser cette vidéo')}</button>
              </div></div>
          </article>`).join('') : `<p class="learn-message">${t('Aucune vidéo trouvée.')}</p>`;
        if (result.pages > 1 || page > 1) {
          pages.innerHTML = `<button type="button" class="learn-button learn-button-light" data-bunny-action="prev" ${page <= 1 ? 'disabled' : ''}>${t('Précédent')}</button>
            <span>${t('Page {0} sur {1}', [page, Math.max(page, result.pages)])}</span>
            <button type="button" class="learn-button learn-button-light" data-bunny-action="next" ${page >= result.pages ? 'disabled' : ''}>${t('Suivant')}</button>`;
        }
        feedback(I18n.t(result.total === 1 ? '{0} vidéo' : '{0} vidéos', [new Intl.NumberFormat(I18n.locale()).format(result.total)]));
      } catch (error) {
        if (!current.aborted && !signal.aborted) {
          rows.innerHTML = `<button type="button" class="learn-button learn-button-light" data-bunny-action="retry-list">${t('Réessayer')}</button>`;
          feedback(error.message, true);
        }
      } finally {
        if (!current.aborted) rows.setAttribute('aria-busy', 'false');
      }
    }

    function preview(video) {
      const region = get('[data-bunny-preview]');
      region.innerHTML = `<div class="learn-bunny-preview-heading"><strong>${safeText(video.title)}</strong>
        <button type="button" class="learn-button learn-button-light" data-bunny-action="close-preview">${t('Fermer l’aperçu')}</button></div>
        <div class="learn-player"><iframe src="${safeAttr(video.playbackUrl)}" title="${safeAttr(video.title)}"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`;
      region.hidden = false;
      region.querySelector('button').focus({ preventScroll: true });
      region.scrollIntoView({ block: 'nearest' });
    }

    function chooseFiles(files) {
      if (controller) return;
      const file = files[0];
      picker.value = '';
      if (!file) return;
      if (!tus.supports(file) || file.size > settings.maxUploadBytes) {
        selectedFile = null;
        start.disabled = true;
        get('[data-bunny-filename]').textContent = '';
        feedback(I18n.t('Choisissez un fichier vidéo pris en charge de 230 Go ou moins.'), true);
        return;
      }
      selectedFile = file;
      savedSelection = null;
      get('[data-bunny-filename]').textContent = file.name;
      start.textContent = I18n.t('Démarrer le téléversement');
      start.disabled = false;
      bar.hidden = true;
      feedback('');
    }

    async function runUpload() {
      if (controller || !selectedFile) return;
      controller = new AbortController();
      const uploadSignal = controller.signal;
      const file = selectedFile;
      const part = target;
      start.disabled = picker.disabled = true;
      cancel.hidden = false;
      bar.hidden = false;
      bar.value = 0;
      feedback(I18n.t('Vérification du fichier…'));
      let uploaded = false;
      try {
        let digest = knownHashes.get(file);
        if (!digest) {
          digest = await tus.fingerprint(file, { signal: uploadSignal, progress: value => { bar.value = value * 100; } });
          knownHashes.set(file, digest);
        }
        const metadata = {
          title: file.name.replace(/\.[^.]+$/, '').slice(0, 160).trim() || I18n.t('Vidéo'),
          filename: file.name, size: file.size, fingerprint: digest
        };
        const authorize = () => request('/bunny/uploads', 'POST', metadata, uploadSignal);
        let authorized = await authorize();
        bar.value = 0;
        const id = authorized.video.id;
        while (authorized.upload) {
          const credentials = authorized.upload;
          try {
            feedback(I18n.t('Téléversement vers Bunny Stream…'));
            await tus.transfer(file, { ...credentials, location: credentials.location || storedLocation(id) }, {
              signal: uploadSignal,
              progress: value => { bar.value = value * 100; },
              retrying: () => feedback(I18n.t('Connexion interrompue. Reprise du téléversement…')),
              remember: async location => {
                storedLocation(id, location);
                await request('/bunny/uploads/' + id + '/location', 'PUT', { location }, uploadSignal).catch(() => {});
              }
            });
            await request('/bunny/uploads/' + id + '/complete', 'POST', {}, uploadSignal);
            break;
          } catch (error) {
            const expired = Date.now() / 1000 >= credentials.expiresAt - 15;
            if (!expired || ![400, 401, 403].includes(error.status)) throw error;
            authorized = await authorize();
            if (authorized.upload && authorized.upload.expiresAt <= credentials.expiresAt) throw error;
          }
        }
        uploaded = true;
        storedLocation(id, '');
        bar.value = 100;
        const latest = await request(idPath(id), 'GET', undefined, uploadSignal).catch(() => authorized.video);
        if (uploadSignal.aborted || signal.aborted) return;
        const video = latest.status === 'pending' && authorized.upload ? { ...latest, status: 'processing' } : latest;
        savedSelection = video;
        apply(part, video);
        feedback(I18n.t('Vidéo ajoutée au tutoriel.') + ' ' + stateLabel(video));
        start.textContent = I18n.t('Démarrer le téléversement');
        selectedFile = null;
      } catch (error) {
        if (!signal.aborted) {
          feedback(uploadSignal.aborted ? I18n.t('Téléversement interrompu. Vous pouvez le reprendre.') :
            (error.localized ? error.message : I18n.t('Le téléversement a échoué. Réessayez pour reprendre le fichier.')), !uploadSignal.aborted);
          start.textContent = I18n.t('Reprendre le téléversement');
        }
      } finally {
        controller = null;
        picker.disabled = false;
        start.disabled = uploaded || !selectedFile;
        cancel.hidden = true;
      }
    }

    function setMode(next) {
      listController?.abort();
      stopPreview();
      mode = next;
      feedback('');
      for (const node of dialog.querySelectorAll('[data-bunny-view]')) node.hidden = !settings?.enabled || node.dataset.bunnyView !== next;
      for (const name of ['browse', 'upload']) {
        const button = get('[data-bunny-action=' + name + ']');
        button.disabled = !settings?.enabled;
        button.setAttribute('aria-pressed', String(name === next));
      }
      if (!settings?.enabled) feedback(I18n.t('La connexion à Bunny Stream n’est pas configurée.'), true);
      else if (next === 'browse') list();
    }

    form.addEventListener('click', async event => {
      const button = event.target.closest('[data-bunny-open]');
      if (!button) return;
      openButton = button;
      target = button.dataset.bunnyPart;
      if (!dialog.open) dialog.showModal();
      try {
        settings ||= await request('/bunny', 'GET', undefined, signal);
        if (dialog.open && !signal.aborted) setMode(button.dataset.bunnyOpen);
      } catch (error) {
        if (!signal.aborted) feedback(error.message, true);
      }
    }, { signal });
    const clearMetadata = event => {
      const name = event.target?.name;
      const match = /^(partTwo-|alternate-|alternatePartTwo-)?(?:provider|playbackRef|externalId)$/.exec(name || '');
      if (!match) return;
      const part = match[1] || '';
      clearTimeout(watches.get(part));
      field(part, 'bunnyThumbnailUrl').value = '';
      field(part, 'bunnyVideoTitle').value = '';
      summary(part).hidden = true;
      thumbnailChanged();
    };
    form.addEventListener('input', clearMetadata, { signal });
    form.addEventListener('change', event => {
      const toggles = { hasPartTwo: 'partTwo-', hasAlternate: 'alternate-', hasAlternatePartTwo: 'alternatePartTwo-' };
      const prefix = toggles[event.target.name];
      if (prefix !== undefined) {
        thumbnailChanged();
        if (event.target.checked) {
          restoreWatch(prefix);
          if (prefix === 'alternate-' && form.elements.hasAlternatePartTwo.checked) restoreWatch('alternatePartTwo-');
        }
      }
    }, { signal });

    dialog.addEventListener('click', event => {
      const button = event.target.closest('[data-bunny-action]');
      if (!button) return;
      const action = button.dataset.bunnyAction;
      const video = browserRows.get(button.dataset.id);
      if (action === 'close') dialog.close();
      else if (action === 'cancel') controller?.abort();
      else if ((action === 'browse' || action === 'upload') && !controller) setMode(action);
      else if (action === 'prev' || action === 'next') list(listPage + (action === 'prev' ? -1 : 1));
      else if (action === 'retry-list') list(listPage);
      else if (action === 'preview' && video) preview(video);
      else if (action === 'close-preview') stopPreview();
      else if (action === 'choose' && video) { apply(target, video); dialog.close(); }
      else if (action === 'start') runUpload();
    }, { signal });
    dialog.addEventListener('close', () => {
      listController?.abort();
      controller?.abort();
      clearTimeout(searchTimer);
      stopPreview();
      openButton?.focus({ preventScroll: true });
    }, { signal });
    get('.learn-bunny-search').addEventListener('submit', event => {
      event.preventDefault();
      clearTimeout(searchTimer);
      list();
    }, { signal });
    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => list(), 300);
    }, { signal });
    picker.addEventListener('change', () => chooseFiles(picker.files), { signal });
    for (const name of ['dragenter', 'dragover']) drop.addEventListener(name, event => {
      event.preventDefault();
      drop.classList.add('is-dragging');
    }, { signal });
    drop.addEventListener('dragleave', event => {
      if (!drop.contains(event.relatedTarget)) drop.classList.remove('is-dragging');
    }, { signal });
    drop.addEventListener('drop', event => {
      event.preventDefault();
      drop.classList.remove('is-dragging');
      chooseFiles(event.dataTransfer.files);
    }, { signal });

    function restoreWatch(part) {
      const id = field(part, 'externalId').value;
      const title = field(part, 'bunnyVideoTitle').value;
      if (field(part, 'provider').value !== 'bunny' || !GUID.test(id) || !title) return;
      const video = {
        id, title, status: field(part, 'videoStatus').value, durationSeconds: Number(field(part, 'durationSeconds').value),
        thumbnailUrl: field(part, 'bunnyThumbnailUrl').value
      };
      showSummary(part, video);
      watch(part, video);
    }
    parts.forEach(restoreWatch);
    return () => {
      lifetime.abort();
      listController?.abort();
      controller?.abort();
      clearTimeout(searchTimer);
      watches.forEach(clearTimeout);
      dialog.remove();
    };
  }

  window.ArtyTutorialBunny = { mount };
})();
