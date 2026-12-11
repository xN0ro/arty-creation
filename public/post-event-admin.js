(() => {
  'use strict';

  const base = '/api/admin/post-event';
  const en = () => I18n.language() === 'en';
  const t = (fr, english) => en() ? english : fr;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const node = id => document.getElementById(id);
  const tabs = () => ({
    reviews: t('Avis clients', 'Customer reviews'), deliveries: t('Historique des envois', 'Delivery history'),
    automation: t('Automatisation', 'Automation'), campaigns: t('Campagnes courriel', 'Email campaigns')
  });
  const deliveryLabel = status => ({
    new: t('À envoyer', 'Ready to queue'), pending: t('En attente', 'Pending'),
    sending: t('En cours', 'Sending'), sent: t('Envoyé', 'Sent'),
    failed: t('Échec', 'Failed'), skipped: t('Exclu', 'Skipped')
  })[status] || '—';
  const errors = () => ({
    delivery_unknown: t('Livraison non confirmée · renvoi bloqué', 'Delivery unconfirmed · retry locked'),
    delivery_uncertain: t('Livraison non confirmée par le fournisseur', 'Provider acceptance could not be confirmed'),
    provider_rejected: t('Courriel refusé par le fournisseur', 'Provider rejected the email'),
    eligibility_changed_uncertain: t('Destinataire devenu non admissible', 'Recipient is no longer eligible'),
    ineligible: t('Destinataire devenu non admissible', 'Recipient is no longer eligible'),
    before_automation: t('Avant l’activation de l’automatisation', 'Before automation was enabled')
  });
  const date = time => time ? new Intl.DateTimeFormat(en() ? 'en-CA' : 'fr-CA', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Toronto'
  }).format(new Date(time)) : '—';
  const score = value => value === null ? '—' : new Intl.NumberFormat(en() ? 'en-CA' : 'fr-CA', {
    maximumFractionDigits: 1, minimumFractionDigits: 1
  }).format(value);
  let section = 'reviews',workspace = 'reviews';
  let filters = {};
  let data;
  let generation = 0;
  let emailLocale = 'fr';
  let selectedEvent = '', selectedCampaign = '', campaignLocale = 'fr', campaignDirty = false;

  async function api(suffix, method = 'GET', body) {
    const response = await artyFetch(base + suffix, {
      method, headers: authH(), ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || t('La demande a échoué.', 'The request failed.'));
    return result;
  }

  function showMessage(message, error = false) {
    const box = node('postEventMessage');
    if (!box) return;
    box.textContent = message;
    box.classList.toggle('pea-error', error);
  }

  const option = (value, label, active) => `<option value="${esc(value)}" ${active === value ? 'selected' : ''}>${esc(label)}</option>`;
  const eventOptions = (label, value, events = data.events) => option('', label, value) +
    events.map(event => option(event.id, `${event.title} · ${event.date || t('Archivé', 'Archived')}`, value)).join('');
  const emailEditor = window.ArtyPostEventEmail.create({ t, esc, option, eventOptions });

  function overview() {
    const { summary, byEvent } = data;
    const distribution = summary.distribution.map((_, index) => {
      const rating = 5 - index;
      const total = summary.distribution[rating - 1];
      return `<div class="pea-distribution-row"><span>${rating} <span aria-hidden="true">★</span></span><meter min="0" max="${Math.max(summary.count, 1)}" value="${total}" aria-label="${rating}/5"></meter><span>${total}</span></div>`;
    }).join('');
    return `<div class="pea-overview">
      <article class="pea-card pea-total"><h3>${t('Note moyenne', 'Average rating')}</h3><strong>${score(summary.average)} <small>/ 5</small></strong>
        <p>${summary.count} ${summary.count === 1 ? t('avis reçu', 'review received') : t('avis reçus', 'reviews received')}</p></article>
      <article class="pea-card"><h3>${t('Répartition des notes', 'Rating distribution')}</h3>${distribution}</article>
      <article class="pea-card pea-events"><h3>${t('Avis par événement', 'Reviews by event')}</h3>
        ${byEvent.length ? `<ul>${byEvent.map(row => `<li><button type="button" data-event="${esc(row.id)}">${esc(row.title)}</button><strong>${score(row.average)} <span>★ · ${row.count}</span></strong></li>`).join('')}</ul>` :
          `<p>${t('Aucun avis pour le moment.', 'No reviews yet.')}</p>`}</article>
    </div>`;
  }

  function filterForm() {
    const extras = section === 'reviews' ? `
      <label>${t('Note', 'Rating')}<select name="rating">${option('', t('Toutes', 'All'), filters.rating)}
        ${[5, 4, 3, 2, 1].map(rating => option(String(rating), `${rating} ★`, filters.rating)).join('')}</select></label>
      <label>${t('Visibilité', 'Visibility')}<select name="moderation">
        ${option('', t('Toutes', 'All'), filters.moderation)}
        ${option('consented', t('À approuver', 'Awaiting approval'), filters.moderation)}
        ${option('approved', t('Publié', 'Published'), filters.moderation)}
        ${option('private', t('Privé', 'Private'), filters.moderation)}</select></label>` : `
      <label>${t('Type', 'Type')}<select name="channel">
        ${option('', t('Tous', 'All'), filters.channel)}
        ${option('follow-up', t('Remerciements', 'Thank-you emails'), filters.channel)}
        ${option('campaign', t('Campagnes', 'Campaigns'), filters.channel)}</select></label>
      <label>${t('Statut', 'Status')}<select name="status">${option('', t('Tous', 'All'), filters.status)}
        ${['sent', 'failed', 'pending', 'skipped'].map(status => option(status, deliveryLabel(status), filters.status)).join('')}</select></label>`;
    return `<form id="postEventFilters" class="pea-filters">
      <label>${t('Rechercher', 'Search')}<input type="search" name="q" maxlength="180" value="${esc(filters.q)}"
        placeholder="${section === 'reviews' ? t('Nom, courriel ou commentaire', 'Name, email or comment') : t('Nom ou courriel', 'Name or email')}"></label>
      <label>${t('Événement', 'Event')}<select name="event">${eventOptions(t('Tous les événements', 'All events'), filters.event, data.filterEvents)}</select></label>
      ${filters.campaign ? `<input name="campaign" type="hidden" value="${esc(filters.campaign)}">` : ''}
      ${extras}<button class="pea-button" type="submit">${t('Filtrer', 'Apply filters')}</button>
      <button type="button" class="pea-link" data-action="clear">${t('Effacer', 'Clear')}</button>
    </form>`;
  }

  function pager(listing) {
    if (listing.pages <= 1) return '';
    return `<nav class="pea-pager" aria-label="${t('Pagination', 'Pagination')}">
      <button class="pea-button pea-secondary" type="button" data-page="${listing.page - 1}" ${listing.page === 1 ? 'disabled' : ''}>${t('Précédent', 'Previous')}</button>
      <span>${listing.page} / ${listing.pages}</span>
      <button class="pea-button pea-secondary" type="button" data-page="${listing.page + 1}" ${listing.page === listing.pages ? 'disabled' : ''}>${t('Suivant', 'Next')}</button>
    </nav>`;
  }

  function reviewsTable() {
    const reviews = data.reviews.rows.map(row => `
      <tr><td><strong>${esc(row.name || row.email)}</strong><small>${esc(row.email)}</small></td>
        <td>${esc(row.title)}<small>${date(row.submittedAt)}</small></td>
        <td><span class="pea-stars" aria-label="${row.rating}/5">${'★'.repeat(row.rating)}${'☆'.repeat(5 - row.rating)}</span></td>
        <td class="pea-comment">${esc(row.comment || '—')}</td>
        <td><span class="pea-pill ${row.approved ? 'pea-ok' : row.permission ? 'pea-wait' : ''}">${row.approved ?
          t('Publié', 'Published') : row.permission ? t('À approuver', 'Awaiting approval') : t('Privé', 'Private')}</span>
          ${row.permission ? `<button class="pea-link" type="button" data-moderate="${row.id}" data-publish="${!row.approved}">${row.approved ?
            t('Retirer', 'Unpublish') : t('Approuver', 'Approve')}</button>` : ''}</td></tr>`).join('');
    return `<section class="pea-card pea-list"><h3>${t('Avis reçus', 'Submitted reviews')} <small>${data.reviews.total}</small></h3>
      ${filterForm()}
      <div class="pea-table"><table aria-label="${t('Avis reçus', 'Submitted reviews')}"><thead><tr>
        <th>${t('Client', 'Customer')}</th><th>${t('Événement', 'Event')}</th><th>${t('Note', 'Rating')}</th>
        <th>${t('Commentaire', 'Comment')}</th><th>${t('Visibilité', 'Visibility')}</th>
      </tr></thead><tbody>${reviews || `<tr><td colspan="5">${t('Aucun avis ne correspond.', 'No matching reviews.')}</td></tr>`}</tbody></table></div>
      ${pager(data.reviews)}</section>`;
  }

  function engagement(row, kind) {
    if (row.status !== 'sent' || (kind === 'review' && row.campaignId)) return '—';
    const submission = kind === 'review' && row.reviewSubmitted ? `<small>${t('Avis soumis', 'Review submitted')}</small>` : '';
    const time = kind === 'email' ? row.emailOpenedAt : row.reviewOpenedAt;
    if (time) return `<span class="pea-pill pea-ok">${t('Ouverture détectée', 'Open detected')}</span><small>${date(time)}</small>${submission}`;
    return `<small>${row.tracking ? t('Aucune ouverture détectée', 'No open detected') : t('Suivi indisponible', 'Tracking unavailable')}</small>${submission}`;
  }

  function deliveriesTable() {
    const rows = data.deliveries.rows.map(row => {
      const detail = row.attemptHistory?.length ? `<details><summary>${row.attempts} ${row.attempts === 1 ?
        t('tentative', 'attempt') : t('tentatives', 'attempts')}</summary><ol>${row.attemptHistory.map(attempt =>
        `<li>${date(attempt.at)} · ${deliveryLabel(attempt.status)}${attempt.providerStatus ? ' (' + attempt.providerStatus + ')' : ''}</li>`).join('')}</ol>
        ${row.providerId && !row.simulated ? `<small>Resend · ${esc(row.providerId)}</small>` : ''}</details>` : '';
      return `<tr><td><strong>${esc(row.name || row.email)}</strong><small>${esc(row.email)} · ${row.locale.toUpperCase()}</small></td>
        <td>${esc(row.title)}<small>${row.campaignId ? t('Campagne', 'Campaign') : row.source === 'auto' ? t('Automatique', 'Automatic') : t('Manuel', 'Manual')}</small></td>
        <td><span class="pea-pill ${row.status === 'sent' ? 'pea-ok' : row.status === 'failed' ? 'pea-bad' : 'pea-wait'}">${deliveryLabel(row.status)}</span>
          ${row.simulated ? `<small>${t('Simulation', 'Simulation')}</small>` : ''}
          ${row.error ? `<small>${esc(errors()[row.error] || row.error)}</small>` : ''}</td>
        <td>${date(row.sentAt || row.lastAttemptAt || row.dueAt)}${detail}</td>
        <td>${engagement(row, 'email')}</td><td>${engagement(row, 'review')}</td>
        <td>${row.canRetry && data.mode !== 'off' ? `<button class="pea-link" type="button" data-retry="${row.id}">${t('Réessayer', 'Retry')}</button>` : '—'}</td></tr>`;
    }).join('');
    return `<section class="pea-card pea-list"><h3>${t('Historique des courriels', 'Email delivery history')} <small>${data.deliveries.total}</small></h3>
      <p class="pea-help">${t('Le suivi est facultatif pour les clients. Le blocage ou le préchargement des images peut fausser les ouvertures.', 'Tracking is optional for customers. Image blocking and preloading can affect open counts.')}</p>
      ${filterForm()}<div class="pea-table"><table aria-label="${t('Historique des envois', 'Delivery history')}"><thead><tr>
        <th>${t('Destinataire', 'Recipient')}</th><th>${t('Événement ou campagne', 'Event or campaign')}</th><th>${t('Statut', 'Status')}</th>
        <th>${t('Activité', 'Activity')}</th><th>${t('Courriel ouvert', 'Email opened')}</th><th>${t('Lien d’avis ouvert', 'Review link opened')}</th><th>${t('Action', 'Action')}</th>
      </tr></thead><tbody>${rows || `<tr><td colspan="7">${t('Aucun envoi ne correspond.', 'No matching deliveries.')}</td></tr>`}</tbody></table></div>
      ${pager(data.deliveries)}</section>`;
  }

  function automation() {
    const mode = data.mode === 'off' ? t('Envoi client désactivé par la configuration du site.', 'Customer delivery is disabled in the site configuration.') :
      data.mode === 'simulate' ? t('Mode simulation · Aucun courriel ne quitte le site.', 'Simulation mode · No email leaves the site.') : '';
    return `<div class="pea-automation">
      <section class="pea-card">
        <h3>${t('Envoi automatique', 'Automatic delivery')}</h3>
        ${mode ? `<p class="pea-callout">${mode}</p>` : ''}
        <form id="postEventSettings">
          <label class="pea-check"><input type="checkbox" name="enabled" ${data.settings.enabled ? 'checked' : ''}>
            ${t('Envoyer un courriel après chaque événement', 'Send a follow-up after each event')}</label>
          <label>${t('Délai après la fin de l’événement (heures)', 'Delay after the event ends (hours)')}
            <input type="number" name="delay" min="1" max="720" value="${data.settings.delayHours}" required></label>
          <button type="submit" class="pea-button">${t('Enregistrer', 'Save settings')}</button>
        </form>
      </section>
      <section class="pea-card">
        <h3>${t('Envoyer pour un événement passé', 'Send for a past event')}</h3>
        <form id="postEventRecipients">
          <label>${t('Événement terminé', 'Past event')}<select name="event" required>${eventOptions(t('Choisir un événement', 'Choose an event'), selectedEvent)}</select></label>
          <button type="submit" class="pea-button pea-secondary">${t('Voir les destinataires', 'Review recipients')}</button>
        </form>
        <div id="postEventRecipientList" aria-live="polite"></div>
      </section>
      ${emailEditor.templateEditor(data.templateCopy)}
      <section class="pea-card pea-preview-panel">
        <h3>${t('Aperçu et envoi d’essai', 'Preview and test email')}</h3>
        <p class="pea-help">${t('L’envoi d’essai utilise le texte enregistré.', 'Test emails use the saved copy.')}</p>
        <form id="postEventTest">
          <label>${t('Langue du courriel', 'Email language')}<select name="locale">${option('fr', 'Français', emailLocale)}${option('en', 'English', emailLocale)}</select></label>
          <label>${t('Adresse d’essai autorisée', 'Approved test address')}<input type="email" name="email" ${data.testMode === 'off' ? 'disabled' : 'required'}></label>
          <button type="submit" class="pea-button pea-secondary" ${data.testMode === 'off' ? 'disabled' : ''}>${t('Envoyer un essai', 'Send test email')}</button>
        </form>
        ${data.testMode === 'off' ? `<p>${t('L’envoi d’essai est désactivé dans la configuration.', 'Test delivery is disabled in the site configuration.')}</p>` : ''}
        <p id="postEventSubject"></p><iframe id="postEventEmailPreview" sandbox title="${t('Aperçu du courriel', 'Email preview')}"></iframe>
      </section></div>`;
  }

  async function refresh(message) {
    const version = ++generation;
    const panel = node('adminReviewsPanel');
    if (!panel || currentUser?.role !== 'admin') return;
    if (!panel.querySelector('.pea-shell')) panel.textContent = t('Chargement des avis…', 'Loading reviews…');
    panel.setAttribute('aria-busy', 'true');
    try {
      const response = await api('?' + new URLSearchParams({ ...filters, ...(selectedCampaign ? { draft: selectedCampaign } : {}) }));
      if (version !== generation || currentUser?.role !== 'admin') return;
      data = response;
      campaignDirty = false;
      if (data.campaign && !data.campaign.copy[campaignLocale]) campaignLocale = Object.keys(data.campaign.copy)[0];
      panel.innerHTML = `<div class="pea-shell">
        <header class="pea-header"><div><h2>${workspace==='campaigns'?t('Campagnes courriel','Email campaigns'):t('Avis après événement','Post-event reviews')}</h2>
          <p>${t('Suivez les avis et les courriels envoyés après vos ateliers.', 'Track workshop feedback and follow-up emails.')}</p></div>
          <button class="pea-button pea-secondary" data-action="refresh" type="button">${t('Actualiser', 'Refresh')}</button></header>
        <nav class="pea-nav" aria-label="${t('Sections des avis', 'Review sections')}">${Object.entries(tabs()).filter(([key])=>workspace==='campaigns'?['campaigns','deliveries'].includes(key):key!=='campaigns').map(([key, label]) =>
          `<button type="button" data-section="${key}" aria-current="${section === key ? 'page' : 'false'}">${label}</button>`).join('')}</nav>
        <div id="postEventMessage" class="pea-message" role="status"></div>
        ${section === 'reviews' ? overview() + reviewsTable() : section === 'deliveries' ? deliveriesTable() : section === 'automation' ? automation() : emailEditor.campaignPanel(data, campaignLocale)}
      </div>`;
      if (message) showMessage(message);
      if (section === 'automation') void loadPreview();
      if (section === 'campaigns') {
        emailEditor.updateCampaignForm(node('postEventCampaignForm'));
        if (data.campaign) void loadCampaignPreview();
      }
    } catch (error) {
      if (version !== generation) return;
      if (node('postEventMessage')) showMessage(error.message, true);
      else panel.textContent = error.message;
    } finally {
      if (version === generation) panel.removeAttribute('aria-busy');
    }
  }

  async function loadPreview(draftLocale) {
    const frame = node('postEventEmailPreview');
    if (!frame) return;
    const locale = draftLocale || emailLocale;
    const draft = draftLocale ? new FormData(node('postEventTemplates')) : null;
    if (draftLocale) {
      emailLocale = draftLocale;
      node('postEventTest').elements.locale.value = draftLocale;
    }
    try {
      const response = await api('/email-preview?lang=' + locale, draft ? 'POST' : 'GET',
        draft ? { copy: emailEditor.readCopy(draft, draftLocale) } : undefined);
      if (!frame.isConnected || locale !== emailLocale) return;
      node('postEventSubject').textContent = response.subject;
      frame.srcdoc = response.html;
      if (draft) node('postEventSubject').scrollIntoView({ block: 'center' });
    } catch (error) { if (frame.isConnected) showMessage(error.message, true); }
  }

  async function listRecipients(id) {
    const target = node('postEventRecipientList');
    if (!target) return;
    const result = await api('/events/' + encodeURIComponent(id) + '/recipients');
    if (selectedEvent !== id || !target.isConnected) return;
    const deliveryOff = data.mode === 'off';
    const unavailable = deliveryOff ?
      t('L’envoi est désactivé dans la configuration du site.', 'Sending is disabled in the site configuration.') :
      result.count ? '' : t('Aucun nouveau courriel à envoyer pour cet événement.', 'There are no new emails to send for this event.');
    target.innerHTML = `<p><strong>${result.count}</strong> ${t('courriel(s) à mettre en file', 'email(s) ready to queue')}</p>
      ${result.rows.length ? `<div class="pea-recipient-list"><ul>${result.rows.map(row => `<li><span>${esc(row.name || row.email)}
        <small>${esc(row.email)} · ${row.locale.toUpperCase()}</small></span><span class="pea-pill">${row.canQueue ?
          t('À envoyer', 'Ready to queue') : deliveryLabel(row.status)}</span></li>`).join('')}</ul></div>` :
        `<p>${t('Aucun destinataire admissible. Seules les personnes admissibles dont la présence est enregistrée figurent dans cette liste.',
          'No eligible recipients. This list only includes eligible guests with a checked-in ticket.')}</p>`}
      ${unavailable ? `<p class="pea-callout">${unavailable}</p>` : ''}
      <button type="button" class="pea-button" data-queue="${esc(result.fingerprint)}" ${unavailable ? 'disabled' : ''}>
        ${t('Confirmer l’envoi', 'Confirm and queue emails')}</button>`;
  }

  async function loadCampaignPreview() {
    const frame = node('postEventCampaignPreview');
    if (!frame || !data.campaign) return;
    const id = selectedCampaign, locale = campaignLocale;
    try {
      const response = await api('/campaigns/' + id + '/preview?lang=' + locale);
      if (!frame.isConnected || id !== selectedCampaign || locale !== campaignLocale) return;
      node('postEventCampaignSubject').textContent = response.subject;
      frame.srcdoc = response.html;
    } catch (error) { if (frame.isConnected) showMessage(error.message, true); }
  }

  async function listCampaignRecipients(page) {
    const target = node('postEventCampaignRecipients'), id = selectedCampaign;
    if (!target || campaignDirty) return;
    const result = await api('/campaigns/' + id + '/recipients?page=' + page);
    if (id !== selectedCampaign || !target.isConnected || campaignDirty) return;
    const rows = result.recipients;
    const deliveryOff = data.mode === 'off';
    const unavailable = deliveryOff ?
      t('L’envoi est désactivé dans la configuration du site.', 'Sending is disabled in the site configuration.') :
      result.count ? '' : t('Cette campagne n’a aucun destinataire admissible qui a accepté les courriels promotionnels.',
        'This campaign has no eligible recipients who opted in to marketing emails.');
    target.innerHTML = `<p><strong>${result.count}</strong> ${t('destinataire(s) admissible(s)', 'eligible recipient(s)')}</p>
      ${rows.rows.length ? `<div class="pea-recipient-list"><ul>${rows.rows.map(row => `<li><span>${esc(row.name || row.email)}
        <small>${esc(row.email)}</small></span><span class="pea-pill">${row.locale.toUpperCase()}</span></li>`).join('')}</ul></div>` : ''}
      ${rows.pages > 1 ? `<div class="pea-pager"><button class="pea-button pea-secondary" type="button"
        data-campaign-recipients="${rows.page - 1}" ${rows.page <= 1 ? 'disabled' : ''}>${t('Précédent', 'Previous')}</button>
        <span>${rows.page} / ${rows.pages}</span><button class="pea-button pea-secondary" type="button"
        data-campaign-recipients="${rows.page + 1}" ${rows.page >= rows.pages ? 'disabled' : ''}>${t('Suivant', 'Next')}</button></div>` : ''}
      ${unavailable ? `<p class="pea-callout">${unavailable}</p>` : ''}
      <button type="button" class="pea-button" data-campaign-send="${esc(result.fingerprint)}" ${unavailable ? 'disabled' : ''}>
        ${t('Confirmer la campagne', 'Confirm campaign')} · ${result.count}</button>`;
  }

  async function handleClick(event) {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const { section: destination, action, page, event: eventId, moderate, publish, retry, queue } = button.dataset;
    if (destination) { if(!canLeave())return;section = destination; filters = workspace==='campaigns'&&destination==='deliveries'?{channel:'campaign'}:{}; await refresh(); return; }
    if (action === 'new-campaign' || button.dataset.campaign) {
      if(!canLeave())return;selectedCampaign = button.dataset.campaign || '';
      await refresh();
      return;
    }
    if (button.dataset.campaignHistory) {
      section = 'deliveries';
      filters = { campaign: button.dataset.campaignHistory, channel: 'campaign' };
      await refresh();
      return;
    }
    if (button.dataset.templatePreview) { await loadPreview(button.dataset.templatePreview); return; }
    if (button.dataset.campaignRecipients || button.dataset.campaignSend) {
      if (campaignDirty) return;
      button.disabled = true;
      try {
        if (button.dataset.campaignRecipients) await listCampaignRecipients(button.dataset.campaignRecipients);
        else {
          const result = await api('/campaigns/' + selectedCampaign + '/queue', 'POST', { fingerprint: button.dataset.campaignSend });
          await refresh(t(`Campagne mise en file pour ${result.count} destinataire(s).`, `Campaign queued for ${result.count} recipient(s).`));
        }
      } catch (error) { showMessage(error.message, true); }
      finally { button.disabled = false; }
      return;
    }
    if (action === 'refresh') { await refresh(); return; }
    if (action === 'clear') { filters = {}; await refresh(); return; }
    if (page || eventId) {
      filters = { ...filters, ...(page ? { page } : { event: eventId, page: '1' }) };
      await refresh();
      return;
    }
    if (!moderate && !retry && !queue) return;
    button.disabled = true;
    try {
      if (moderate) {
        const approved = publish === 'true';
        await api('/reviews/' + moderate, 'PATCH', { approved });
        await refresh(approved ? t('Avis publié.', 'Review published.') : t('Avis retiré du site.', 'Review unpublished.'));
      } else if (retry) {
        await api('/deliveries/' + retry + '/retry', 'POST', {});
        await refresh(t('Nouvelle tentative mise en file.', 'Retry queued.'));
      } else {
        const result = await api('/events/' + encodeURIComponent(selectedEvent) + '/queue', 'POST', { fingerprint: queue });
        await refresh(t(`${result.count} courriel(s) mis en file.`, `${result.count} email(s) queued.`));
      }
    } catch (error) { showMessage(error.message, true); }
    finally { button.disabled = false; }
  }

  async function handleSubmit(event) {
    const form = event.target;
    event.preventDefault();
    const inputs = new FormData(form);
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    showMessage('');
    try {
      if (form.id === 'postEventFilters') {
        filters = Object.fromEntries([...inputs.entries()].filter(([, value]) => value));
        await refresh();
      } else if (form.id === 'postEventSettings') {
        await api('/settings', 'PUT', { enabled: inputs.has('enabled'), delayHours: Number(inputs.get('delay')) });
        await refresh(t('Paramètres enregistrés.', 'Settings saved.'));
      } else if (form.id === 'postEventRecipients') {
        selectedEvent = String(inputs.get('event'));
        await listRecipients(selectedEvent);
      } else if (form.id === 'postEventTemplates') {
        const copy = Object.fromEntries(['fr', 'en'].map(locale => [locale, emailEditor.readCopy(inputs, locale)]));
        await api('/templates', 'PUT', { copy, revision: data.templateRevision });
        await refresh(t('Texte automatique enregistré.', 'Automatic copy saved.'));
      } else if (form.id === 'postEventCampaignForm') {
        const language = inputs.get('language');
        const locales = language === 'all' ? ['fr', 'en'] : [language];
        const copy = Object.fromEntries(locales.map(locale => [locale, emailEditor.readCopy(inputs, locale, true)]));
        const payload = { copy, language, name: inputs.get('name'), audience: inputs.get('audience'), eventId: inputs.get('eventId'),
          revision: data.campaign?.revision };
        const result = await (selectedCampaign ? api('/campaigns/' + selectedCampaign, 'PUT', payload) : api('/campaigns', 'POST', payload));
        selectedCampaign = result.id;
        await refresh(t('Brouillon enregistré.', 'Draft saved.'));
      } else if (form.id === 'postEventTest' || form.id === 'postEventCampaignTest') {
        const test = await api('/test', 'POST', { locale: inputs.get('locale'), email: inputs.get('email'),
          ...(form.id === 'postEventCampaignTest' ? { campaignId: selectedCampaign } : {}) });
        showMessage(test.result === 'simulated' ? t('Essai simulé.', 'Test simulated.') : t('Courriel d’essai envoyé.', 'Test email sent.'));
      }
    } catch (error) { showMessage(error.message, true); }
    finally { button.disabled = false; }
  }

  function canLeave(){if(campaignDirty&&!confirm(t('Abandonner les modifications non enregistrées ?','Discard unsaved changes?')))return false;campaignDirty=false;return true;}
  function open(initial) {
    if (currentUser?.role !== 'admin') return;
    if(initial==='reviews'||initial==='campaigns'){workspace=initial;section=initial;filters={};selectedCampaign='';campaignDirty=false;}
    const panel = node('adminReviewsPanel');
    if (!panel.dataset.bound) {
      panel.dataset.bound = '1';
      panel.addEventListener('click', handleClick);
      panel.addEventListener('submit', handleSubmit);
      panel.addEventListener('input', event => {
        if (event.target.form?.id !== 'postEventCampaignForm') return;
        campaignDirty = true;
        node('postEventCampaignRecipients')?.replaceChildren();
        for (const button of node('postEventCampaignTest')?.querySelectorAll('button')||[]) button.disabled = true;
        showMessage(t('Enregistrez vos modifications avant de vérifier les destinataires.', 'Save your changes before reviewing recipients.'));
      });
      panel.addEventListener('change', event => {
        if (event.target.form?.id === 'postEventCampaignForm') emailEditor.updateCampaignForm(event.target.form);
        if (event.target.form?.id === 'postEventCampaignTest' && event.target.name === 'locale') {
          campaignLocale = event.target.value;
          void loadCampaignPreview();
        }

        if (event.target.form?.id === 'postEventTest' && event.target.name === 'locale') {
          emailLocale = event.target.value;
          void loadPreview();
        }
        if (event.target.form?.id === 'postEventRecipients' && event.target.name === 'event') {
          selectedEvent = event.target.value;
          node('postEventRecipientList').textContent = '';
        }
      });
    }
    node('postEventAdminTab').textContent = t('Avis clients', 'Reviews');
    return refresh();
  }

  function clear() {
    generation++;
    section = 'reviews';workspace='reviews';
    filters = {};
    data = undefined;
    selectedEvent = '';
    selectedCampaign = '';
    campaignDirty = false;
    node('adminReviewsPanel')?.replaceChildren();
  }

  window.ArtyPostEventAdmin = { open, clear, canLeave };
})();
