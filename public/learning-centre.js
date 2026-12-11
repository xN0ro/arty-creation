(() => {
  'use strict';

  const t = (key, values) => safeText(I18n.t(key, values));
  const filterKeys = ['videoLanguage', 'technique', 'difficulty', 'audience', 'category', 'kit', 'min', 'max'];
  const keys = ['q', ...filterKeys, 'sort', 'page'];
  const filterActive = params => ['q', ...filterKeys, 'subcategory'].some(key => params.has(key));
  const languageLabels = { fr: 'Français', en: 'Anglais' };
  const mobile = matchMedia('(max-width: 820px)');
  const centre = () => document.getElementById('tutorialCentre');
  const listLink = () => artyLocalizedPath('/tutorials');
  const lessonLink = id => artyLocalizedPath('/tutorials/' + encodeURIComponent(id));
  const arrow = '<span aria-hidden="true">→</span>';
  const searchIcon = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"></circle><path d="m15 15 4.5 4.5"></path></svg>';
  const playIcon = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M9 5.8v12.4L19 12z"></path></svg>';
  const image = (url, priority = false) => url
    ? `<img src="${safeAttr(url)}" alt="" ${priority ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`
    : '';
  const queryFrom = params => new URLSearchParams([...keys, 'subcategory'].flatMap(key =>
    params.has(key) && params.get(key) !== '' ? [[key, params.get(key)]] : []));
  let routeController;
  let resultsController;
  let timer;
  let drawerReturn;

  function duration(value) {
    if (!value) return '';
    const minutes = Math.floor(value / 60);
    const seconds = value % 60;
    const label = minutes ? I18n.t('{0} min', [minutes]) : '';
    return [label, seconds ? I18n.t('{0} s', [seconds]) : ''].filter(Boolean).join(' ');
  }

  function badges(item) {
    const difficulty = item.options.find(option => option.kind === 'difficulty');
    const technique = item.options.find(option => option.kind === 'technique');
    const videoLanguages = (item.videoLanguages || []).map(code => ({ kind: 'language', label: I18n.t(languageLabels[code]) }));
    const parts = item.partCount > 1 ? [{ kind: 'parts', label: I18n.t('{0} parties', [item.partCount]) }] : [];
    return [difficulty, technique, ...videoLanguages, ...parts].filter(Boolean).map(option =>
      `<span class="learn-badge learn-badge-${safeAttr(option.kind)}">${safeText(option.label)}</span>`
    ).join('');
  }

  function card(item) {
    const time = duration(item.durationSeconds);
    return `<article class="learn-card"><a href="${safeAttr(lessonLink(item.id))}">
      <div class="learn-card-image">${image(item.thumbnailUrl)}<span class="learn-play-icon">${playIcon}</span>
        ${item.featured ? `<span class="learn-featured-label">${t('À la une')}</span>` : ''}
        ${time ? `<span class="learn-duration">${safeText(time)}</span>` : ''}</div>
      <div class="learn-card-body"><div class="learn-badges">${badges(item)}</div>
        <h3>${safeText(item.title)}</h3>
        ${item.description ? `<p>${safeText(item.description)}</p>` : ''}
        <span class="learn-card-cta">${t('Voir le tutoriel')} ${arrow}</span>
      </div></a></article>`;
  }

  function section(label, items) {
    if (!items?.length) return '';
    return `<section class="learn-section"><h2>${t(label)}</h2>
      <div class="learn-grid">${items.map(card).join('')}</div></section>`;
  }

  function hero() {
    return `<header class="learn-hero learn-hero-compact">
      <div class="learn-hero-copy"><p class="learn-kicker">${t('Centre d’apprentissage Arty')}</p>
        <h1>${t('Tutoriels créatifs')}</h1>
        <p class="learn-hero-description">${t('Du premier mélange de couleurs aux dernières retouches, suivez nos tutoriels vidéo étape par étape.')}</p>
      </div>
      <span class="learn-header-decoration" aria-hidden="true"><svg viewBox="0 0 160 130" fill="none"><path d="M32 24c28-14 73-12 98 17 25 31 8 63-20 73-23 8-47-4-51-19-6-22 24-26 23-41-1-17-39-8-50-30Z" fill="#e7f4f2"/><path d="M13 95c31-22 63-47 107-60" stroke="#f3c39d" stroke-width="11" stroke-linecap="round"/><path d="M33 109 117 28m0 0 10-17 8 9-18 8" stroke="#127581" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="31" cy="108" r="8" fill="#e09a67"/><circle cx="140" cy="70" r="5" fill="#127581"/></svg></span>
    </header>`;
  }

  function skeleton() {
    return `<div class="learn-grid" role="status" aria-label="${t('Chargement…')}">
      ${'<div class="learn-skeleton" aria-hidden="true"></div>'.repeat(3)}</div>`;
  }

  function message(title, copy, action = '') {
    return `<div class="learn-message"><h2>${t(title)}</h2><p>${t(copy)}</p>${action}</div>`;
  }

  function errorMessage() {
    return message('Chargement impossible', 'Le centre d’apprentissage est temporairement indisponible.',
      `<button class="learn-button learn-button-light" type="button" data-learn-retry>${t('Réessayer')}</button>`);
  }

  async function data(path, signal) {
    const response = await artyFetch(path, { signal, cache: 'no-cache' });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }

  function select(name, label, choices, { any = true } = {}) {
    return `<label class="learn-field"><span id="learnLabel-${safeAttr(name)}">${t(label)}</span>
      <select name="${safeAttr(name)}" aria-labelledby="learnLabel-${safeAttr(name)}">
      ${any ? `<option value="">${t('Tous les choix')}</option>` : ''}
      ${choices.map(([id, label]) => `<option value="${safeAttr(id)}">${safeText(label)}</option>`).join('')}
    </select></label>`;
  }

  function filterFields(data) {
    const pairs = options => options.map(option => [option.id, option.label]);
    const choices = kind => pairs(data.options.filter(option => option.kind === kind));
    return `<div id="learnFilterFields" class="learn-filter-fields">
      ${select('videoLanguage', 'Langue de la vidéo', Object.entries(languageLabels).map(([code, label]) => [code, I18n.t(label)]))}
      ${select('technique', 'Technique', choices('technique'))}
      ${select('difficulty', 'Niveau', choices('difficulty'))}
      ${select('audience', 'Public', choices('audience'))}
      ${select('category', 'Catégorie', choices('category'))}
      ${select('kit', 'Kit de peinture', data.kits.map(kit => [kit.id, kit.name]))}
      <fieldset><legend>${t('Durée (minutes)')}</legend><div class="learn-filter-range">
        <label><span class="learn-visually-hidden">${t('Durée minimale')}</span><input name="min" type="number" min="0" max="8640" inputmode="numeric" placeholder="${t('Min.')}" /></label>
        <label><span class="learn-visually-hidden">${t('Durée maximale')}</span><input name="max" type="number" min="0" max="8640" inputmode="numeric" placeholder="${t('Max.')}" /></label>
      </div></fieldset>
      <button class="learn-button learn-button-light learn-clear" type="button" data-learn-clear>${t('Tout effacer')}</button>
    </div>`;
  }

  function searchBar() {
    return `<form id="learnSearch" role="search" aria-label="${t('Rechercher des tutoriels')}">
      <label for="learnSearchInput" class="learn-visually-hidden">${t('Rechercher des tutoriels')}</label>
      ${searchIcon}<input type="search" id="learnSearchInput" name="q" maxlength="180" placeholder="${t('Rechercher une technique, un titre…')}">
      <button class="learn-button learn-button-primary" type="submit">${t('Rechercher')}</button>
    </form>`;
  }

  function library(data) {
    return `<section id="learnLibrary" class="learn-section learn-library" aria-labelledby="learnLibraryHeading">
      <header class="learn-library-header"><div><h2 id="learnLibraryHeading" tabindex="-1">${t('Tous les tutoriels')}</h2><p>${t('Trouvez votre prochaine inspiration.')}</p></div></header>
      <div class="learn-quick-filters" role="group" aria-label="${t('Technique')}">
        <button type="button" data-learn-technique="" aria-pressed="true">${t('Tous les choix')}</button>
        ${data.options.filter(option => option.kind === 'technique').map(option => `<button type="button" data-learn-technique="${safeAttr(option.id)}" aria-pressed="false">${safeText(option.label)}</button>`).join('')}
      </div>
      <div class="learn-layout">
        <aside class="learn-filter-sidebar" aria-label="${t('Filtres')}">
          <h3>${t('Filtres')}</h3><div id="learnDesktopFilters">${filterFields(data)}</div>
        </aside>
        <div class="learn-results">
          <div class="learn-results-bar">
            <button class="learn-button learn-button-light learn-filter-toggle" type="button" data-learn-filter aria-haspopup="dialog" aria-controls="learnDrawer">${t('Filtres')}</button>
            <p role="status" aria-live="polite" id="learnCount"></p>
            ${select('sort', 'Trier par', [
              ['newest', I18n.t('Les plus récents')], ['oldest', I18n.t('Les plus anciens')],
              ['alphabetical', I18n.t('Alphabétique')], ['featured', I18n.t('Ordre du centre')]
            ], { any: false })}
          </div>
          <div id="learnResults" aria-busy="false"></div>
        </div>
      </div>
      <dialog id="learnDrawer" aria-labelledby="learnDrawerHeading">
        <div class="learn-drawer-head"><h2 id="learnDrawerHeading">${t('Filtres')}</h2>
          <button class="learn-icon-button" type="button" data-learn-close aria-label="${t('Fermer les filtres')}" autofocus>×</button>
        </div><div id="learnDrawerFields"></div>
        <button class="learn-button learn-button-primary" type="button" data-learn-close>${t('Afficher les résultats')}</button>
      </dialog>
    </section>`;
  }

  function renderResults(root, result, params) {
    const hasFilter = filterActive(params);
    root.querySelectorAll('[data-learn-technique]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.learnTechnique === (params.get('technique') || ''))));
    const count = new Intl.NumberFormat(I18n.locale()).format(result.total);
    root.querySelector('#learnCount').textContent = I18n.t(result.total === 1 ? '{0} tutoriel' : '{0} tutoriels', [count]);
    const results = root.querySelector('#learnResults');
    results.setAttribute('aria-busy', 'false');
    if (!result.items.length) {
      results.innerHTML = hasFilter
        ? message('Aucun résultat', 'Essayez un autre mot-clé ou retirez un filtre.',
          `<button type="button" class="learn-button learn-button-light" data-learn-clear>${t('Tout effacer')}</button>`)
        : message('Aucun tutoriel disponible pour le moment.', 'Revenez bientôt pour découvrir nos prochaines vidéos.');
      return;
    }
    results.innerHTML = `<div class="learn-grid">${result.items.map(card).join('')}</div>
      ${result.pages > 1 ? `<nav class="learn-pagination" aria-label="${t('Pages des tutoriels')}">
        <button class="learn-button learn-button-light" type="button" data-learn-page="${result.page - 1}" ${result.page <= 1 ? 'disabled' : ''}>${t('Précédent')}</button>
        <span>${t('Page {0} sur {1}', [result.page, result.pages])}</span>
        <button class="learn-button learn-button-light" type="button" data-learn-page="${result.page + 1}" ${result.page >= result.pages ? 'disabled' : ''}>${t('Suivant')}</button>
      </nav>` : ''}`;
  }

  function readControls(root, params) {
    const next = new URLSearchParams();
    for (const key of keys.filter(key => key !== 'page')) {
      const field = root.querySelector(`[name="${key}"]`);
      if (!field || !field.validity.valid) return null;
      const value = field.value.trim();
      if (value && !(key === 'sort' && value === 'newest')) next.set(key, value);
    }
    if (params) next.set('page', params);
    return next;
  }

  function updateLocation(params) {
    const url = new URL(location.href);
    if (url.hash.startsWith('#/')) {
      const [path, old] = url.hash.split('?');
      const query = new URLSearchParams(old);
      [...keys, 'subcategory'].forEach(key => query.delete(key));
      params.forEach((value, key) => query.set(key, value));
      url.hash = path + (query.size ? '?' + query : '');
    } else {
      [...keys, 'subcategory'].forEach(key => url.searchParams.delete(key));
      params.forEach((value, key) => url.searchParams.set(key, value));
    }
    history.replaceState(history.state, '', url);
  }

  function closeDrawer() {
    const dialog = document.getElementById('learnDrawer');
    if (dialog?.open) dialog.close();
    const fields = document.getElementById('learnFilterFields');
    const target = document.getElementById('learnDesktopFilters');
    if (fields && target && fields.parentElement !== target) target.append(fields);
    document.body.classList.remove('learn-drawer-open');
    if (mobile.matches) drawerReturn?.focus();
    drawerReturn = null;
  }

  mobile.addEventListener('change', closeDrawer);

  function bindLibrary(root, initial, params, signal) {
    const drawer = root.querySelector('#learnDrawer');
    const current = () => !signal.aborted && root.isConnected;
    for (const key of keys) {
      const field = root.querySelector(`[name="${key}"]`);
      if (field && params.has(key)) field.value = params.get(key);
    }
    const min = root.querySelector('[name="min"]');
    const max = root.querySelector('[name="max"]');
    renderResults(root, initial, params);
    drawer.addEventListener('close', closeDrawer, { signal });
    drawer.addEventListener('click', event => { if (event.target === drawer) closeDrawer(); }, { signal });

    async function load(page, { focus = false } = {}) {
      if (!current()) return;
      clearTimeout(timer);
      max.setCustomValidity(max.value && min.value && Number(max.value) < Number(min.value) ? I18n.t('La durée maximale doit être supérieure ou égale à la durée minimale.') : '');
      if (!max.validity.valid) max.reportValidity();
      const next = readControls(root, page);
      if (!next) {
        root.querySelector('#learnResults').setAttribute('aria-busy', 'false');
        return;
      }
      resultsController?.abort();
      resultsController = new AbortController();
      const { signal: requestSignal } = resultsController;
      const results = root.querySelector('#learnResults');
      results.setAttribute('aria-busy', 'true');
      updateLocation(next);
      const query = new URLSearchParams(next);
      query.set('resultsOnly', '1');
      try {
        const result = await data('/api/tutorials?' + query, requestSignal);
        if (current() && !requestSignal.aborted) renderResults(root, result, next);
        if (focus && current() && !requestSignal.aborted) {
          root.querySelector('#learnLibraryHeading').focus({ preventScroll: true });
          root.querySelector('#learnLibrary').scrollIntoView({ block: 'start' });
        }
      } catch (error) {
        if (current() && !requestSignal.aborted) {
          results.setAttribute('aria-busy', 'false');
          results.innerHTML = errorMessage();
        }
      }
    }

    root.querySelector('#learnSearch').addEventListener('submit', event => { event.preventDefault(); load(); }, { signal });
    root.addEventListener('input', event => {
      if (!['q', 'min', 'max'].includes(event.target.name)) return;
      clearTimeout(timer);
      resultsController?.abort();
      timer = setTimeout(() => load(), 250);
    }, { signal });
    root.addEventListener('change', event => {
      if (event.target.tagName !== 'SELECT') return;
      load();
    }, { signal });
    root.addEventListener('click', event => {
      const trigger = event.target.closest('button');
      if (!trigger) return;
      if (trigger.hasAttribute('data-learn-filter') && !drawer.open) {
        drawerReturn = trigger;
        root.querySelector('#learnDrawerFields').append(root.querySelector('#learnFilterFields'));
        drawer.showModal();
        document.body.classList.add('learn-drawer-open');
      } else if (trigger.hasAttribute('data-learn-technique')) {
        root.querySelector('[name="technique"]').value = trigger.dataset.learnTechnique;
        load();
      } else if (trigger.hasAttribute('data-learn-close')) closeDrawer();
      else if (trigger.hasAttribute('data-learn-clear')) {
        root.querySelectorAll('#learnSearch input,#learnFilterFields input,#learnFilterFields select').forEach(field => { field.value = ''; });
        root.querySelector('[name="sort"]').value = 'newest';
        if (!drawer.open) root.querySelector('#learnSearchInput').focus({ preventScroll: true });
        load();
      } else if (trigger.hasAttribute('data-learn-page')) load(trigger.dataset.learnPage, { focus: true });
      else if (trigger.hasAttribute('data-learn-retry')) load();
    }, { signal });
  }

  const safePlayerUrl = value => {
    try {
      const url = new URL(value, location.origin);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
    } catch {
      return null;
    }
  };

  const playerCleanup = new WeakMap();
  const playerScripts = new Map();
  const partName = index => I18n.t('Partie {0}', [index + 1]);
  const partsFor = item => item.parts || [{ player: item.player, durationSeconds: item.durationSeconds }];

  function loadPlayerScript(src) {
    if (!playerScripts.has(src)) {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      const ready = new Promise((resolve, reject) => {
        script.addEventListener('load', resolve, { once: true });
        script.addEventListener('error', reject, { once: true });
      }).catch(error => {
        playerScripts.delete(src);
        script.remove();
        throw error;
      });
      playerScripts.set(src, ready);
      document.head.append(script);
    }
    return playerScripts.get(src);
  }

  function watchBunnyEnd(frame, origin, ended, signal) {
    const subscribe = () => {
      frame.contentWindow?.postMessage(JSON.stringify({
        context: 'player.js', version: '0.1.0', method: 'addEventListener', value: 'ended', listener: 'arty-lesson'
      }), origin);
    };
    frame.addEventListener('load', subscribe, { signal });
    window.addEventListener('message', event => {
      if (event.source !== frame.contentWindow || event.origin !== origin) return;
      let message = event.data;
      if (typeof message === 'string') {
        try { message = JSON.parse(message); } catch { return; }
      }
      if (message?.context !== 'player.js') return;
      if (message.event === 'ready') subscribe();
      if (message.event === 'ended') ended();
    }, { signal });
  }

  async function watchFrameEnd(frame, provider, ended, signal) {
    if (provider === 'vimeo') {
      await loadPlayerScript('https://player.vimeo.com/api/player.js');
      if (signal.aborted || !window.Vimeo?.Player) return;
      const player = new window.Vimeo.Player(frame);
      player.on('ended', ended);
      signal.addEventListener('abort', () => player.off('ended', ended), { once: true });
    }
    if (provider === 'youtube') {
      if (!window.YT?.Player) {
        await loadPlayerScript('https://www.youtube.com/iframe_api');
        if (!window.YT?.Player && window.YT?.ready) {
          await new Promise(resolve => {
            signal.addEventListener('abort', resolve, { once: true });
            window.YT.ready(resolve);
          });
        }
      }
      if (signal.aborted || !window.YT?.Player) return;
      const player = new window.YT.Player(frame, { events: {
        onStateChange: ({ data }) => { if (data === window.YT.PlayerState.ENDED) ended(); }
      } });
      signal.addEventListener('abort', () => player.destroy(), { once: true });
    }
  }

  function playPoster(item, descriptor) {
    return image(item.thumbnailUrl, true) + (descriptor
      ? `<button type="button" class="learn-player-trigger"><span class="learn-play-icon">${playIcon}</span><span>${t('Lire la vidéo')}</span></button>`
      : `<p class="learn-player-error">${t('Cette vidéo est temporairement indisponible.')}</p>`);
  }

  function stopPlayer(root) {
    const player = root?.querySelector('[data-learn-player]');
    if (player) playerCleanup.get(player)?.();
  }

  function attachPlayer(root, item) {
    const stage = root.querySelector('[data-learn-player]');
    if (!stage) return;
    const parts = partsFor(item);
    const buttons = [...root.querySelectorAll('[data-learn-part]')];
    const sourceLink = root.querySelector('[data-learn-source]');
    const status = root.querySelector('[data-learn-part-status]');
    const controls = new AbortController();
    let active = 0;
    let current;
    playerCleanup.set(stage, () => {
      controls.abort();
      current?.abort();
      stage.replaceChildren();
      playerCleanup.delete(stage);
    });

    function play(index, { automatic = false, focus = false } = {}) {
      if (controls.signal.aborted || !parts[index]) return;
      const part = parts[index];
      const descriptor = part.player;
      const url = descriptor && safePlayerUrl(descriptor.url);
      current?.abort();
      current = new AbortController();
      const { signal } = current;
      active = index;
      buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
      if (sourceLink) {
        sourceLink.hidden = !url;
        if (url) sourceLink.href = url.href;
      }
      if (status) status.textContent = automatic ? I18n.t('Lecture de la partie {0}.', [index + 1]) : '';
      if (!url) {
        stage.innerHTML = playPoster(item, null);
        return;
      }

      const ended = () => {
        if (!signal.aborted && parts[index + 1]?.player) play(index + 1, { automatic: true });
      };
      const hasNext = Boolean(parts[index + 1]?.player);
      const native = descriptor.kind === 'native';
      const element = document.createElement(native ? 'video' : 'iframe');
      const title = parts.length > 1 ? item.title + ' — ' + partName(index) : item.title;
      element.title = title;
      if (native) {
        element.controls = true;
        element.playsInline = true;
        element.preload = 'none';
        element.setAttribute('aria-label', title);
        if (hasNext) element.addEventListener('ended', ended, { once: true, signal });
        element.addEventListener('error', () => {
          const notice = document.createElement('p');
          notice.className = 'learn-player-error';
          notice.setAttribute('role', 'status');
          notice.textContent = I18n.t('Cette vidéo ne peut pas être lue dans ce navigateur.');
          element.replaceWith(notice);
        }, { once: true, signal });
      } else {
        if (descriptor.sandbox) element.setAttribute('sandbox', 'allow-scripts allow-forms allow-presentation');
        url.searchParams.set('autoplay', descriptor.provider === 'bunny' ? 'true' : '1');
        if (hasNext) {
          url.searchParams.set('loop', descriptor.provider === 'bunny' ? 'false' : '0');
          if (descriptor.provider === 'bunny') watchBunnyEnd(element, url.origin, ended, signal);
          if (descriptor.provider === 'youtube') {
            url.searchParams.set('enablejsapi', '1');
            url.searchParams.set('origin', location.origin);
          }
        }
        element.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
        element.allowFullscreen = true;
        element.referrerPolicy = 'strict-origin-when-cross-origin';
      }
      element.src = url.href;
      stage.replaceChildren(element);
      if (!native && hasNext) watchFrameEnd(element, descriptor.provider, ended, signal).catch(() => {});
      if (native) element.play().catch(() => {});
      if (focus) element.focus({ preventScroll: true });
    }

    stage.addEventListener('click', event => {
      if (event.target.closest('.learn-player-trigger')) play(active, { focus: true });
    }, { signal: controls.signal });
    buttons.forEach((button, index) => button.addEventListener('click', () => {
      if (index !== active || !stage.querySelector('iframe,video')) play(index);
    }, { signal: controls.signal }));
    root.querySelectorAll('[data-learn-language]').forEach(button => button.addEventListener('click', () => {
      const code = button.dataset.learnLanguage;
      const version = item.videoVersions?.[code];
      if (!version || code === item.selectedVideoLanguage) return;
      const next = { ...item, ...version, selectedVideoLanguage: code, partCount: version.parts.length, player: version.parts[0]?.player || null };
      const panel = root.querySelector('[data-learn-video-panel]');
      stopPlayer(root);
      panel.innerHTML = videoPanel(next);
      const metadata = root.querySelector('[data-learn-metadata]');
      if (metadata) metadata.innerHTML = badges(next) + (next.durationSeconds ? '<span class="learn-badge">' + safeText(duration(next.durationSeconds)) + '</span>' : '');
      if (sourceLink) {
        const url = next.player && safePlayerUrl(next.player.url);
        sourceLink.hidden = !url;
        if (url) sourceLink.href = url.href;
        else sourceLink.removeAttribute('href');
      }
      attachPlayer(root, next);
      panel.querySelector('[data-learn-language="' + code + '"]')?.focus({ preventScroll: true });
    }, { signal: controls.signal }));
  }

  function videoPanel(item) {
    const parts = partsFor(item), first = parts[0]?.player;
    const versions = Object.keys(item.videoVersions || {});
    const names = { fr: 'Français', en: 'English' };
    return `<div class="learn-video-heading"><span>${t('Langue de la vidéo')}</span>
      <div class="learn-language-switch" role="group" aria-label="${t('Langue de la vidéo')}">
        ${versions.length > 1 ? versions.map(code => `<button type="button" data-learn-language="${safeAttr(code)}" lang="${safeAttr(code)}" aria-pressed="${item.selectedVideoLanguage === code}">${safeText(names[code])}</button>`).join('') :
          `<span>${safeText(item.videoLanguages?.map(code => names[code]).filter(Boolean).join(' / ') || t('Non précisé'))}</span>`}
      </div></div>
      <div class="learn-player" data-learn-player>${playPoster(item, first)}</div>
      ${parts.length > 1 ? `<div class="learn-part-list" role="group" aria-label="${t('Parties du tutoriel')}">
        ${parts.map((part, index) => `<button type="button" data-learn-part="${index}" aria-pressed="${index === 0}" ${part.player ? '' : 'disabled'}>
          <strong>${safeText(partName(index))}</strong>
          ${part.durationSeconds ? `<small>${safeText(duration(part.durationSeconds))}</small>` : ''}
        </button>`).join('')}</div><p class="learn-visually-hidden" role="status" data-learn-part-status></p>` : ''}`;
  }
  function detailContent(item, { preview = false } = {}) {
    const parts = partsFor(item);
    const first = parts[0]?.player;
    const date = item.publishedAt && new Date(item.publishedAt);
    const dateLabel = date && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat(I18n.locale(), { dateStyle: 'long' }).format(date) : '';
    const time = duration(item.durationSeconds);
    const metadata = item.options.filter(option => option.kind !== 'difficulty' && option.kind !== 'technique').map(option => option.label);
    const list = (items, kind, title) => items?.length ? `<section class="learn-lesson-block"><h2>${t(title)}</h2>
      <${kind}>${items.map(step => `<li>${safeText(step)}</li>`).join('')}</${kind}></section>` : '';
    const locationLabel = I18n.t('Navigation du tutoriel');
    const breadcrumb = !preview ? `<nav class="learn-crumb" aria-label="${t('Fil d’Ariane')}">
      <a href="${safeAttr(artyLocalizedPath('/'))}">${t('Accueil')}</a><span aria-hidden="true">/</span>
      <a href="${safeAttr(listLink())}">${t('Tutoriels')}</a><span aria-hidden="true">/</span><span aria-current="page">${safeText(item.title)}</span>
    </nav>` : '';
    const navigation = (item.previous || item.next) && !preview ? `<nav class="learn-lesson-nav" aria-label="${safeAttr(locationLabel)}">
      ${item.previous ? `<a href="${safeAttr(lessonLink(item.previous.id))}"><small>${t('Tutoriel précédent')}</small><strong>${safeText(item.previous.title)}</strong></a>` : ''}
      ${item.next ? `<a href="${safeAttr(lessonLink(item.next.id))}"><small>${t('Tutoriel suivant')}</small><strong>${safeText(item.next.title)}</strong></a>` : ''}
    </nav>` : '';
    const title = preview ? 'h3' : 'h1';
    return `${breadcrumb}<article class="learn-lesson">
      <header class="learn-lesson-head"><div class="learn-badges" data-learn-metadata>${badges(item)}${time ? `<span class="learn-badge">${safeText(time)}</span>` : ''}</div>
        <${title}>${safeText(item.title)}</${title}>
        ${dateLabel ? `<p class="learn-date">${t('Publié le {0}', [dateLabel])}</p>` : ''}
      </header>
      <div class="learn-lesson-layout"><div class="learn-lesson-main">
        <div data-learn-video-panel>${videoPanel(item)}</div>
        <div class="learn-lesson-actions">
          <a data-learn-source target="_blank" rel="noopener noreferrer" ${first ? `href="${safeAttr(first.url)}"` : 'hidden'}>${t('Ouvrir la vidéo dans un nouvel onglet')} ↗</a>
          ${!preview ? `<button type="button" data-learn-share class="learn-button learn-button-light">${t('Partager')}</button><span data-learn-share-status role="status"></span>` : ''}
        </div>
        ${item.description ? `<p class="learn-lesson-description">${safeText(item.description)}</p>` : ''}
        ${list(item.steps, 'ol', 'Les étapes du tutoriel')}
      </div>
      <aside class="learn-lesson-aside">
        ${list(item.materials, 'ul', 'Matériel requis')}
        ${item.kits.length ? `<section class="learn-lesson-block"><h2>${t(item.kits.length === 1 ? 'Kit associé' : 'Kits associés')}</h2>
          ${item.kits.map(kit => `<a class="learn-kit" href="${safeAttr(artyLocalizedPath(kit.path))}">${image(kit.image)}
            <span><strong>${safeText(kit.name)}</strong><small>${t('Voir le kit')} ${arrow}</small></span></a>`).join('')}</section>` : ''}
        ${metadata.length || item.tags.length ? `<p class="learn-lesson-tags">${[...metadata, ...item.tags].map(label => `<span class="learn-badge">${safeText(label)}</span>`).join('')}</p>` : ''}
      </aside></div>
    </article>${navigation}${section('Tutoriels similaires', item.related)}`;
  }

  async function share(root, item) {
    const url = new URL(lessonLink(item.id), location.origin).href;
    const status = root.querySelector('[data-learn-share-status]');
    try {
      if (navigator.share) await navigator.share({ title: item.title, url });
      else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        status.textContent = I18n.t('Lien copié.');
      } else throw new Error();
    } catch (error) {
      if (error.name !== 'AbortError') {
        const input = document.createElement('input');
        input.readOnly = true;
        input.value = url;
        input.setAttribute('aria-label', I18n.t('Lien de partage'));
        status.replaceChildren(input);
        input.select();
      }
    }
  }

  function leave() {
    closeDrawer();
    clearTimeout(timer);
    routeController?.abort();
    resultsController?.abort();
    stopPlayer(centre());
  }

  async function show(h) {
    leave();
    const root = centre();
    if (!root) return;
    routeController = new AbortController();
    const { signal } = routeController;
    const [path, query] = h.split('?');
    const source = new URLSearchParams(query);
    const id = path.split('/')[2] || source.get('tutorial') || source.get('kitId') || source.get('id');
    const params = queryFrom(source);
    root.innerHTML = `<div class="learn-shell">${id ? '' : hero()}
      <div id="learnRouteContent" aria-busy="true">${skeleton()}</div></div>`;
    const content = root.querySelector('#learnRouteContent');
    root.querySelector('[data-learn-jump]')?.addEventListener('click', event => {
      event.preventDefault();
      const search = root.querySelector('#learnSearchInput');
      search?.focus({ preventScroll: true });
      (search || content).scrollIntoView({ block: 'center' });
    }, { signal });
    try {
      if (id) {
        let key;
        try { key = decodeURIComponent(id); } catch { key = id; }
        const item = await data('/api/tutorials/' + encodeURIComponent(key), signal);
        if (signal.aborted) return;
        content.innerHTML = detailContent(item);
        attachPlayer(content, item);
        content.querySelector('[data-learn-share]').addEventListener('click', () => share(content, item), { signal });
      } else {
        const result = await data('/api/tutorials?' + params, signal);
        if (signal.aborted) return;
        content.innerHTML = searchBar() + library(result);
        bindLibrary(content, result, params, signal);
      }
    } catch (error) {
      if (signal.aborted) return;
      content.innerHTML = error.message === '404'
        ? message('Tutoriel introuvable.', 'Ce tutoriel n’est plus disponible.', `<a class="learn-button learn-button-light" href="${safeAttr(listLink())}">${t('Explorer les tutoriels')}</a>`)
        : errorMessage();
      content.querySelector('[data-learn-retry]')?.addEventListener('click', () => show(h), { signal });
    } finally {
      if (!signal.aborted) content.setAttribute('aria-busy', 'false');
    }
  }

  window.ArtyLearning = { show, leave, detailContent, attachPlayer, stopPlayer };
})();
