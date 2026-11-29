'use strict';

const { createRateLimiter } = require('./traffic-protection');
const { escapeHtml, sampleEvent } = require('./post-event-email');
const openPixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const { emailKey, language } = require('./post-event-reviews');

function publicPage(locale, title, contents, script = false) {
  const en = locale === 'en';
  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="${script ? 'noindex,nofollow' : 'index,follow'}">
  <title>${escapeHtml(title)} · ARTY Création</title>
  <link rel="icon" href="/logoarty.png"><link rel="stylesheet" href="/post-event-review.css?v=2">
  ${script ? '<script src="/post-event-review.js?v=2" defer></script>' : ''}
</head>
<body>
  <header class="review-header"><div class="review-wrap">
    <a class="review-brand" href="/?lang=${locale}"><img src="/logoarty.png" width="57" alt="ARTY!"><span>Création</span></a>
    ${script ? '' : `<a href="/events?lang=${locale}">${en ? 'Upcoming events' : 'Prochains événements'} <span aria-hidden="true">↗</span></a>`}
  </div></header>
  ${contents}
  <footer class="review-footer"><div class="review-wrap">
    <span>ARTY Création · Ottawa &amp; Gatineau</span>
    <a href="/?lang=${locale}#/privacy">${en ? 'Privacy' : 'Confidentialité'}</a>
    <a href="/contact?lang=${locale}">${en ? 'Contact us' : 'Nous joindre'}</a>
  </div></footer>
</body>
</html>`;
}

function install({ app, service, fullAdminOnly, recordOptOut, previewSite }) {
  const base = '/api/admin/post-event';
  const reqLocale = req => language(req.locale || req.query.lang);
  const endpoint = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  };
  const safePage = (req, res, next) => {
    endpoint(req, res, () => {
      res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
      next();
    });
  };
  const fail = (req, res, status, french, english) => res.status(status).json({ error: reqLocale(req) === 'en' ? english : french });
  const publicLimit = createRateLimiter({ scope: 'review-link', windowMs: 10 * 60_000, max: 45 });
  const submitLimit = createRateLimiter({ scope: 'review-submit', windowMs: 10 * 60_000, max: 12 });
  const testLimit = createRateLimiter({ scope: 'review-test', windowMs: 15 * 60_000, max: 5 });

  app.get('/avis', safePage, (req, res) => {
    const locale = language(req.query.lang);
    const en = locale === 'en';
    const title = en ? 'Tell us how it went' : 'Comment ça s’est passé ?';
    res.type('html').send(publicPage(locale, title, `
      <main class="review-wrap review-layout">
        <section class="review-intro">
          <figure class="review-photo"><img src="/post-event-workshop.webp" alt="" fetchpriority="high"></figure>
          <div class="review-intro-copy"><p>${en ? 'Your Arty workshop' : 'Votre atelier Arty'}</p><h1>${title}</h1>
          <span id="reviewEvent">${en ? 'Your feedback helps us make the next workshop better.' : 'Votre avis nous aide à améliorer nos prochains ateliers.'}</span></div>
        </section>
        <section id="reviewInteractive" class="review-card" aria-live="polite">${en ? 'Opening your link…' : 'Ouverture de votre lien…'}</section>
        <noscript><p>${en ? 'Enable JavaScript to open your invitation.' : 'Activez JavaScript pour ouvrir votre invitation.'}</p></noscript>
      </main>`, true));
  });

  app.get('/avis-publics', safePage, (req, res) => {
    const locale = language(req.query.lang);
    const en = locale === 'en';
    const title = en ? 'Workshop reviews' : 'Avis sur nos ateliers';
    const listing = service.publicReviews(locale, req.query.page);
    const cards = listing.rows.map(row => `
      <article class="review-card published-review">
        <div class="published-stars" aria-label="${row.rating}/5">${'★'.repeat(row.rating)}${'☆'.repeat(5 - row.rating)}</div>
        <h2>${escapeHtml(row.title)}</h2>${row.comment ? `<p>${escapeHtml(row.comment)}</p>` : ''}
      </article>`).join('');
    const href = page => `/avis-publics?lang=${locale}&amp;page=${page}`;
    const previous = listing.page > 1 ? `<a href="${href(listing.page - 1)}">${en ? 'Previous page' : 'Page précédente'}</a>` : '';
    const next = listing.page < listing.pages ? `<a href="${href(listing.page + 1)}">${en ? 'Next page' : 'Page suivante'}</a>` : '';
    res.type('html').send(publicPage(locale, title, `
      <main class="review-wrap published-layout">
        <h1>${title}</h1>
        <div class="published-grid">${cards || `<p>${en ? 'No published reviews yet.' : 'Aucun avis publié pour le moment.'}</p>`}</div>
        <nav class="published-pagination" aria-label="${en ? 'Review pages' : 'Pages d’avis'}">${previous}${next}</nav>
      </main>`));
  });

  app.use('/api/event-reviews', endpoint);
  app.get('/api/event-reviews/open/:token.gif', (req, res) => {
    if (req.method === 'GET') {
      try { service.observeOpen(req.params.token); }
      catch (error) { console.error('Arty email open:', error.message); }
    }
    res.type('gif').send(openPixel);
  });

  app.post('/api/event-reviews/link', publicLimit, (req, res) => {
    const result = service.review(req.body?.token);
    res.status(result.result === 'invalid' ? 404 : 200).json(result);
  });
  app.post('/api/event-reviews/submit', submitLimit, (req, res) => {
    const result = service.review(req.body?.token, req.body || {});
    const code = { saved: 201, complete: 409, fields: 400, invalid: 404 }[result.result];
    res.status(code).json(result);
  });
  app.post('/api/event-reviews/unsubscribe', submitLimit, (req, res) => {
    const recipient = service.unsubscribe(req.body?.token);
    if (!recipient) return res.status(404).json({ result: 'invalid' });
    if (recipient.marketing) recordOptOut(recipient.email);
    res.json({ result: 'unsubscribed' });
  });

  app.use(base, endpoint, fullAdminOnly);
  app.get(base, (req, res) => {
    const query = Object.fromEntries(Object.entries(req.query).filter(([, value]) => typeof value === 'string'));
    res.json(service.dashboard(query, reqLocale(req)));
  });
  app.put(base + '/settings', (req, res) => {
    const settings = service.settings(req.body?.enabled, req.body?.delayHours, req.session.email);
    if (!settings) return fail(req, res, 400, 'Vérifiez le délai et la configuration d’envoi.', 'Check the delay and delivery configuration.');
    res.json(settings);
  });
  app.get(base + '/email-preview', (req, res) => {
    // The same-origin frame loads this preview directly from the authenticated admin UI.
    res.json(service.preview(language(req.query.lang), previewSite));
  });
  const saveCopy = which => (req, res) => {
    const result = which === 'templates' ? service.saveTemplates(req.body, req.session.email) :
      service.saveCampaign(req.params.id, req.body, req.session.email);
    if (result.result === 'changed') return fail(req, res, 409, 'La version a changé. Actualisez la page.', 'The saved version changed. Refresh this page.');
    if (result.result === 'fields') return fail(req, res, 400, 'Vérifiez les champs, les variables et les adresses HTTPS.', 'Check the fields, personalization variables and HTTPS links.');
    res.status(which === 'campaign' && !req.params.id ? 201 : 200).json(result);
  };
  app.put(base + '/templates', saveCopy('templates'));
  app.post(base + '/email-preview', (req, res) => {
    const preview = req.body?.copy && service.preview(language(req.query.lang), previewSite, false, req.body.copy);
    if (!preview) return fail(req, res, 400, 'Vérifiez le texte avant de prévisualiser.', 'Check the email copy before previewing.');
    res.json(preview);
  });
  app.post(base + '/campaigns', saveCopy('campaign'));
  app.put(base + '/campaigns/:id', saveCopy('campaign'));
  app.get(base + '/campaigns/:id/preview', (req, res) => {
    const preview = service.campaignPreview(req.params.id, language(req.query.lang), previewSite);
    if (!preview) return fail(req, res, 404, 'Aucun aperçu dans cette langue.', 'No preview is available in this language.');
    res.json(preview);
  });
  const campaignAudience = method => (req, res) => {
    const result = service.campaignSelection(req.params.id, req.query.page, req.body?.fingerprint, method, req.session.email);
    if (result.result === 'disabled') return fail(req, res, 503, 'L’envoi est désactivé dans la configuration du site.', 'Delivery is disabled in the site configuration.');
    if (result.result === 'event') return fail(req, res, 404, 'Cet événement terminé est introuvable.', 'This past event could not be found.');
    if (result.result === 'changed') return fail(req, res, 409, 'Le brouillon ou la liste a changé. Vérifiez les destinataires à nouveau.', 'The draft or recipient list changed. Review the recipients again.');
    res.status(method === 'queue' ? 202 : 200).json(result);
    if (method === 'queue') void service.tick();
  };
  app.get(base + '/campaigns/:id/recipients', campaignAudience('preview'));
  app.post(base + '/campaigns/:id/queue', campaignAudience('queue'));
  app.post(base + '/test', testLimit, async (req, res, next) => {
    try {
      const result = await service.sendTest(language(req.body?.locale), emailKey(req.body?.email), req.body?.campaignId);
      if (result === 'disabled') return fail(req, res, 403, 'Utilisez une adresse d’essai autorisée dans la configuration.', 'Use an approved test address from the configuration.');
      if (result === 'invalid') return fail(req, res, 404, 'Aucun aperçu dans cette langue.', 'No preview is available in this language.');
      if (result === 'failed') return fail(req, res, 502, 'Le fournisseur n’a pas accepté le courriel d’essai.', 'The provider did not accept the test email.');
      res.json({ result });
    } catch (error) { next(error); }
  });
  const choose = method => (req, res) => {
    const result = service.selection(req.params.id, req.body?.fingerprint, method);
    if (result.result === 'event') return fail(req, res, 404, 'Cet événement terminé est introuvable.', 'This past event could not be found.');
    if (result.result === 'disabled') return fail(req, res, 503, 'L’envoi est désactivé dans la configuration du site.', 'Delivery is disabled in the site configuration.');
    if (result.result === 'changed') return fail(req, res, 409, 'La liste a changé. Vérifiez les destinataires à nouveau.', 'The list changed. Review the recipients again.');
    res.status(method === 'queue' ? 202 : 200).json(result);
    if (method === 'queue') void service.tick();
  };
  app.get(base + '/events/:id/recipients', choose('preview'));
  app.post(base + '/events/:id/queue', choose('queue'));
  app.post(base + '/deliveries/:id/retry', (req, res) => {
    if (!/^[a-f0-9]{40}$/.test(req.params.id)) return res.sendStatus(404);
    if (service.retry(req.params.id) !== 'queued') {
      return fail(req, res, 409, 'Ce courriel ne peut pas être renvoyé.', 'This email can’t be retried.');
    }
    res.status(202).json({ result: 'queued' });
    void service.tick();
  });
  app.patch(base + '/reviews/:id', (req, res) => {
    if (!/^[a-f0-9]{40}$/.test(req.params.id)) return res.sendStatus(404);
    if (!service.approve(req.params.id, req.body?.approved, req.session.email)) {
      return fail(req, res, 409, 'Cet avis ne peut pas être publié sans permission.', 'This review can’t be published without permission.');
    }
    res.json({ result: 'updated' });
  });
  app.use([base, '/api/event-reviews', '/avis', '/avis-publics'], (error, req, res, next) => {
    console.error('Arty post-event request:', error.message);
    if (res.headersSent) return next(error);
    return fail(req, res, 503, 'Le service est momentanément indisponible. Réessayez sous peu.', 'This service is temporarily unavailable. Try again shortly.');
  });
}

module.exports = { install };
