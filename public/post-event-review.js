(() => {
  'use strict';

  const panel = document.getElementById('reviewInteractive');
  const eventName = document.getElementById('reviewEvent');
  const options = new URLSearchParams(location.hash.slice(1));
  const token = options.get('token');
  const preview = !token && options.get('preview') === '1';
  const unsubscribe = options.get('unsubscribe');
  const reviewOptOut = unsubscribe === 'review';
  const optOut = reviewOptOut || unsubscribe === '1';
  const en = document.documentElement.lang === 'en';
  const lang = en ? 'en' : 'fr';
  const pick = (fr, english) => en ? english : fr;
  const status = {
    invalid: pick('Ce lien est invalide ou a expiré.', 'This link is invalid or has expired.'),
    generic: pick('Un problème est survenu. Réessayez dans un instant.', 'Something went wrong. Try again in a moment.'),
    limit: pick('Trop de tentatives. Réessayez dans quelques minutes.', 'Too many attempts. Try again in a few minutes.')
  };

  async function request(action, fields = {}) {
    const response = await fetch('/api/event-reviews/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Arty-Language': lang },
      body: JSON.stringify({ token, ...fields })
    });
    if (response.status === 429) return { result: 'limit' };
    return response.json();
  }

  function notice(title, message, success = false) {
    panel.classList.add('review-notice');
    panel.innerHTML = `
      <span class="review-seal" aria-hidden="true">${success ? '✓' : '✦'}</span>
      <h2 tabindex="-1"></h2><p></p>`;
    panel.querySelector('h2').textContent = title;
    panel.querySelector('p').textContent = message;
    panel.querySelector('h2').focus({ preventScroll: true });
  }

  function confirmReview() {
    notice(pick('Merci pour votre avis !', 'Thank you for your review!'),
      pick('Votre avis a été enregistré. Merci d’avoir pris le temps de partager votre expérience.', 'We’ve received your feedback. Thank you for taking the time to share your experience.'), true);
  }

  function renderForm() {
    const rating = Number(options.get('rating'));
    const initial = Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : 0;
    const stars = [1, 2, 3, 4, 5].map(value => {
      const label = pick(`${value} ${value === 1 ? 'étoile' : 'étoiles'} sur 5`, `${value} out of 5 stars`);
      return `<label class="review-star ${value <= initial ? 'is-filled' : ''}">
        <input type="radio" name="rating" value="${value}" ${value === initial ? 'checked' : ''} required>
        <span aria-hidden="true">★</span><span class="review-sr">${label}</span>
      </label>`;
    }).join('');
    panel.innerHTML = `
      <form id="reviewForm">
        ${preview ? `<p class="review-preview">${pick('Aperçu · Aucun avis ne sera enregistré.', 'Preview · No review will be saved.')}</p>` : ''}
        <h2>${pick('Votre expérience', 'Your experience')}</h2>
        <fieldset><legend>${pick('Quelle note donneriez-vous à l’atelier ?', 'How would you rate the workshop?')}</legend>
          <div class="review-stars">${stars}</div>
          <div class="review-star-note" aria-live="polite"></div>
        </fieldset>
        <div class="review-field">
          <label for="reviewComment">${pick('Un mot sur votre expérience', 'A note about your experience')} <small>${pick('Facultatif', 'Optional')}</small></label>
          <textarea id="reviewComment" name="comment" maxlength="1000" rows="4" placeholder="${pick('Qu’avez-vous aimé ? Que pourrions-nous améliorer ?', 'What did you enjoy? What could we do better?')}"></textarea>
        </div>
        <label class="review-consent">
          <input type="checkbox" name="permission">
          <span><strong>${pick('J’autorise la publication de mon avis', 'I give permission to publish my review')}</strong><small>${pick('Votre avis pourra apparaître sur le site sans votre nom ni votre adresse courriel.', 'Your review may appear on our website without your name or email address.')}</small></span>
        </label>
        <p class="review-error" role="alert" hidden></p>
        <button class="review-button" type="submit">${pick('Envoyer mon avis', 'Submit my review')} <span aria-hidden="true">→</span></button>
      </form>`;
    const form = panel.querySelector('form');
    const note = form.querySelector('.review-star-note');
    const updateStars = value => {
      for (const label of form.querySelectorAll('.review-star')) {
        label.classList.toggle('is-filled', Number(label.querySelector('input').value) <= value);
      }
      note.textContent = value ? pick(`Votre note · ${value} sur 5`, `Your rating · ${value} out of 5`) :
        pick('Sélectionnez une note de 1 à 5.', 'Select a rating from 1 to 5.');
    };
    updateStars(initial);
    form.addEventListener('change', event => {
      if (event.target.name === 'rating') updateStars(Number(event.target.value));
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (preview) { confirmReview(); return; }
      const button = form.querySelector('button');
      const error = form.querySelector('.review-error');
      const fields = new FormData(form);
      button.disabled = true;
      error.hidden = true;
      let response;
      try {
        response = await request('submit', {
          rating: Number(fields.get('rating')), comment: fields.get('comment'), permission: fields.has('permission')
        });
      } catch { response = {}; }
      if (['saved', 'complete'].includes(response.result)) { confirmReview(); return; }
      error.textContent = status[response.result] || status.generic;
      error.hidden = false;
      button.disabled = false;
    });
  }

  function renderOptOut() {
    document.querySelector('.review-intro h1').textContent = pick('Préférences de courriel', 'Email preferences');
    eventName.hidden = true;
    panel.innerHTML = `
      <h2>${pick('Se désabonner', 'Unsubscribe')}</h2>
      <p>${reviewOptOut ? pick('Vous pouvez cesser de recevoir les invitations à donner un avis après vos événements.',
        'You can stop receiving invitations to review your events.') : pick('Vous pouvez cesser de recevoir les courriels promotionnels d’Arty Création.',
        'You can stop receiving promotional emails from Arty Création.')}</p>
      <p class="review-error" role="alert" hidden></p>
      <button class="review-button" type="button">${pick('Confirmer le désabonnement', 'Confirm unsubscribe')}</button>`;
    const button = panel.querySelector('button');
    const error = panel.querySelector('.review-error');
    button.addEventListener('click', async () => {
      button.disabled = true;
      error.hidden = true;
      let response;
      try {
        response = preview ? { result: 'unsubscribed' } : await request('unsubscribe');
      } catch { response = {}; }
      if (response.result === 'unsubscribed') {
        notice(pick('Désabonnement confirmé', 'Unsubscribe confirmed'), preview ?
          pick('Cet aperçu n’a modifié aucune préférence.', 'This preview did not change any preferences.') :
          pick('Vos préférences de courriel ont été mises à jour.', 'Your email preferences have been updated.'), true);
        return;
      }
      error.textContent = status[response.result] || status.generic;
      error.hidden = false;
      button.disabled = false;
    });
  }

  async function open() {
    if (optOut && (token || preview)) { renderOptOut(); return; }
    if (preview) {
      eventName.textContent = pick('Brunch artistique à l’aquarelle', 'Watercolour Art Brunch');
      renderForm();
      return;
    }
    let response;
    try { response = token ? await request('link') : { result: 'invalid' }; }
    catch { response = {}; }
    if (response.title) eventName.textContent = response.title;
    if (response.result === 'open') renderForm();
    else if (response.result === 'complete') confirmReview();
    else notice(pick('Invitation indisponible', 'Invitation unavailable'), status[response.result] || status.generic);
  }
  void open();
})();
