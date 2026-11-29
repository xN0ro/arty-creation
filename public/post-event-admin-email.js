(() => {
  'use strict';

  function create({ t, esc, option, eventOptions }) {
    const fields = () => ({
      subject: [t('Objet', 'Subject'), 160],
      heading: [t('Titre', 'Headline'), 100],
      greeting: [t('Salutation', 'Greeting'), 120],
      body: [t('Message', 'Message'), 2500],
      reviewHeading: [t('Titre de l’invitation à donner un avis', 'Review invitation title'), 110],
      reviewPrompt: [t('Texte d’invitation', 'Review prompt'), 180],
      reviewLink: [t('Lien de commentaire', 'Comment link label'), 70],
      signOff: [t('Mot de fin', 'Sign-off'), 180],
      ctaLabel: [t('Texte du bouton', 'Button label'), 70],
      ctaUrl: [t('Adresse du bouton (HTTPS)', 'Button URL (HTTPS)'), 500]
    });
    const templateFields = ['subject', 'heading', 'greeting', 'body', 'reviewHeading', 'reviewPrompt', 'reviewLink', 'signOff'];
    const campaignFields = ['subject', 'heading', 'greeting', 'body', 'ctaLabel', 'ctaUrl'];
    const languageNames = { fr: 'Français', en: 'English' };

    function copyFields(locale, copy, campaign, disabled = false) {
      const names = campaign ? campaignFields : templateFields;
      const labels = fields();
      const required = campaign ? ['subject', 'heading', 'body'] : ['subject', 'heading', 'body', 'reviewHeading', 'reviewLink'];
      return `<fieldset class="pea-copy-fields" data-copy-locale="${locale}">
        <legend>${languageNames[locale]}</legend>
        ${names.map(key => {
          const [label, limit] = labels[key];
          const id = `${locale}-${key}`;
          const attrs = `name="${id}" maxlength="${campaign && key === 'body' ? 4500 : limit}" ${required.includes(key) ? 'required' : ''} ${disabled ? 'disabled' : ''}`;
          const value = esc(copy?.[key]);
          const field = key === 'body' ? `<textarea ${attrs} rows="4">${value}</textarea>` :
            `<input ${attrs} type="${key === 'ctaUrl' ? 'url' : 'text'}" value="${value}" ${key === 'ctaUrl' ? 'placeholder="https://"' : ''}>`;
          return `<label>${label}${field}</label>`;
        }).join('')}
        ${campaign ? '' : `<button type="button" class="pea-button pea-secondary" data-template-preview="${locale}">${t('Prévisualiser ce texte', 'Preview this copy')}</button>`}
      </fieldset>`;
    }

    function templateEditor(copy) {
      return `<section class="pea-card pea-preview-panel">
        <h3>${t('Texte du courriel automatique', 'Automatic email copy')}</h3>
        <p class="pea-help">${t('Ce texte remercie les participants et les invite à donner un avis. Utilisez une campagne courriel pour les offres et les événements à venir.',
          'Use this message to thank attendees and request a review. Use an email campaign for offers and upcoming events.')}</p>
        <p class="pea-vars">${t('Variables de personnalisation', 'Personalization variables')} <code>{{firstName}}</code> <code>{{eventName}}</code></p>
        <form id="postEventTemplates" class="pea-editor">
          <div class="pea-editor-grid">${['fr', 'en'].map(locale => copyFields(locale, copy[locale], false)).join('')}</div>
          <div><button class="pea-button" type="submit">${t('Enregistrer le texte automatique', 'Save automatic email copy')}</button></div>
        </form>
      </section>`;
    }

    function campaignPanel(data, previewLocale) {
      const campaign = data.campaign;
      const draft = !campaign || campaign.status === 'draft';
      const locales = ['fr', 'en'].filter(locale => campaign?.copy[locale]);
      const previewOptions = locales.map(locale => option(locale, languageNames[locale], previewLocale)).join('');
      const list = data.campaigns.map(item => {
        const counts = item.counts;
        return `<li><div><strong>${esc(item.name)}</strong>
          <small>${item.status === 'draft' ? t('Brouillon', 'Draft') : `${item.recipientCount} ${t('destinataire(s)', 'recipient(s)')}`}</small>
          ${counts ? `<small>${counts.sent} ${t('envoyés', 'sent')} · ${counts.opened} ${t('ouvertures détectées', 'opens detected')} ·
            ${counts.pending} ${t('en attente', 'pending')} · ${counts.failed} ${t('en échec', 'failed')}${counts.skipped ? ` · ${counts.skipped} ${t('exclus', 'skipped')}` : ''}</small>` : ''}
        </div><div class="pea-campaign-actions">
          <button class="pea-link" type="button" data-campaign="${item.id}">${item.status === 'draft' ? t('Modifier', 'Edit') : t('Voir le message', 'View message')}</button>
          ${item.status === 'queued' ? `<button class="pea-link" type="button" data-campaign-history="${item.id}">${t('Voir les envois', 'View deliveries')}</button>` : ''}
        </div></li>`;
      }).join('');
      return `<div class="pea-campaign">
        <section class="pea-card">
          <div class="pea-card-heading"><h3>${t('Campagnes enregistrées', 'Saved campaigns')}</h3>
          <button class="pea-button pea-secondary" type="button" data-action="new-campaign">${t('Nouvelle campagne', 'New campaign')}</button></div>
          ${list ? `<ul class="pea-campaign-list">${list}</ul>` : `<p>${t('Aucune campagne enregistrée.', 'No saved campaigns.')}</p>`}
        </section>
        <section class="pea-card">
          <h3>${draft ? (campaign ? t('Modifier le brouillon', 'Edit draft') : t('Nouvelle campagne', 'New campaign')) : esc(campaign.name)}</h3>
          ${draft ? `<p class="pea-help">${t('L’envoi de campagne est réservé aux personnes qui ont accepté les communications d’ARTY.',
            'Campaigns go to people who have explicitly opted in to ARTY communications.')}</p>
          <form id="postEventCampaignForm" class="pea-editor">
            <div class="pea-campaign-meta">
              <label>${t('Nom interne', 'Internal name')}<input name="name" aria-label="${t('Nom interne', 'Internal name')}" maxlength="100" value="${esc(campaign?.name)}" required></label>
              <label>${t('Destinataires', 'Audience')}<select name="audience">
                ${option('subscribers', t('Toutes les personnes abonnées', 'All subscribers'), campaign?.audience)}
                ${option('event', t('Participants abonnés à un événement passé', 'Opted-in attendees of a past event'), campaign?.audience)}
              </select></label>
              <label id="postEventCampaignEvent">${t('Événement passé', 'Past event')}<select name="eventId" required>
                ${eventOptions(t('Choisir un événement', 'Choose an event'), campaign?.eventId)}</select></label>
              <label>${t('Langue des destinataires', 'Recipient language')}<select name="language">
                ${option('all', t('Français et anglais', 'French and English'), campaign?.language)}
                ${option('fr', 'Français', campaign?.language)}
                ${option('en', 'English', campaign?.language)}
              </select></label>
            </div>
            <p class="pea-vars">${t('Variables de personnalisation', 'Personalization variables')} <code>{{firstName}}</code>
              <span id="postEventCampaignEventVar"><code>{{eventName}}</code></span></p>
            <div class="pea-editor-grid">${['fr', 'en'].map(locale => copyFields(locale, campaign?.copy[locale], true)).join('')}</div>
            <div><button type="submit" class="pea-button">${t('Enregistrer le brouillon', 'Save draft')}</button></div>
          </form>` : `<p>${t('Campagne mise en file · consultez l’historique pour suivre chaque envoi.',
            'Campaign queued · check delivery history for each message.')}</p>`}
        </section>
        ${campaign ? `<section class="pea-card">
          <h3>${t('Vérifier le message', 'Review the message')}</h3>
          <form id="postEventCampaignTest" class="pea-campaign-test">
            <label>${t('Langue de l’aperçu', 'Preview language')}<select name="locale">${previewOptions}</select></label>
            <label>${t('Adresse d’essai autorisée', 'Approved test address')}<input type="email" name="email" ${data.testMode === 'off' ? 'disabled' : 'required'}></label>
            <button type="submit" class="pea-button pea-secondary" ${data.testMode === 'off' ? 'disabled' : ''}>${t('Envoyer un essai', 'Send test email')}</button>
            ${draft ? `<button type="button" class="pea-button pea-secondary" data-campaign-recipients="1">${t('Voir les destinataires', 'Review recipients')}</button>` : ''}
          </form>
          <div id="postEventCampaignRecipients"></div>
          <p id="postEventCampaignSubject" class="pea-subject"></p>
          <iframe class="pea-mail-frame" id="postEventCampaignPreview" sandbox title="${t('Aperçu de la campagne', 'Campaign preview')}"></iframe>
        </section>` : ''}
      </div>`;
    }

    function readCopy(formData, locale, campaign = false) {
      const names = campaign ? campaignFields : templateFields;
      return Object.fromEntries(names.map(name => [name, String(formData.get(`${locale}-${name}`) ?? '')]));
    }

    function updateCampaignForm(form) {
      if (!form) return;
      const isEvent = form.elements.audience.value === 'event';
      const eventLabel = form.querySelector('#postEventCampaignEvent');
      eventLabel.hidden = !isEvent;
      form.elements.eventId.disabled = !isEvent;
      form.querySelector('#postEventCampaignEventVar').hidden = !isEvent;
      const language = form.elements.language.value;
      for (const group of form.querySelectorAll('[data-copy-locale]')) {
        group.hidden = language !== 'all' && language !== group.dataset.copyLocale;
        group.disabled = group.hidden;
      }
    }

    return { templateEditor, campaignPanel, readCopy, updateCampaignForm };
  }

  window.ArtyPostEventEmail = { create };
})();
