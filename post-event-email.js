'use strict';

const sampleEvent = { title: 'Brunch artistique à l’aquarelle', translations: { en: { title: 'Watercolour Art Brunch' } } };

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, character => entities[character]);
}

function renderEmail({ locale, name, eventTitle, site, address, contact, socials, reviewUrl, unsubscribeUrl, test = false }) {
  const fr = locale !== 'en';
  const greeting = fr ? (name ? `Bonjour ${name},` : 'Bonjour,') : (name ? `Hi ${name},` : 'Hello,');
  const copy = fr ? {
    subject: `Merci d’avoir créé avec nous · ${eventTitle}`,
    heading: 'Merci d’avoir<br>créé avec nous !',
    intro: 'Quel plaisir de vous retrouver autour d’une table, pinceaux en main. Merci d’avoir partagé ce moment avec nous.',
    attended: 'Votre atelier',
    rate: 'Comment s’est passé votre atelier ?',
    invitation: 'Choisissez une note pour nous raconter votre expérience.',
    comment: 'Laisser un commentaire',
    next: 'Au plaisir de peindre à nouveau ensemble.',
    events: 'Découvrir les prochains événements',
    unsubscribe: 'Se désabonner',
    footer: 'Vous recevez ce message à la suite de votre participation à un événement.',
    scale: ['1 étoile sur 5', '2 étoiles sur 5', '3 étoiles sur 5', '4 étoiles sur 5', '5 étoiles sur 5']
  } : {
    subject: `Thank you for creating with us · ${eventTitle}`,
    heading: 'Thank you for<br>creating with us!',
    intro: 'It was a joy to gather around the table, paintbrushes in hand. Thank you for sharing that time with us.',
    attended: 'Your workshop',
    rate: 'How was your workshop?',
    invitation: 'Choose a rating to tell us about your experience.',
    comment: 'Leave a short review',
    next: 'We’d love to paint with you again.',
    events: 'Explore upcoming events',
    unsubscribe: 'Unsubscribe',
    footer: 'You’re receiving this message because you attended an event with us.',
    scale: ['1 star out of 5', '2 stars out of 5', '3 stars out of 5', '4 stars out of 5', '5 stars out of 5']
  };
  const eventsUrl = `${site}/events?lang=${fr ? 'fr' : 'en'}`;
  const stars = copy.scale.map((label, index) => `
        <td width="46" align="center" bgcolor="#fbe9d8" style="border-radius:8px;padding:0">
          <a href="${escapeHtml(reviewUrl + '&rating=' + (index + 1))}" aria-label="${label}" title="${label}" style="display:block;width:46px;line-height:46px;mso-line-height-rule:exactly;font:28px/46px Georgia,serif;text-decoration:none;color:#a64c23">&#9733;</a>
        </td>`).join('<td width="6" style="font-size:0">&nbsp;</td>');
  const socialLinks = socials.map(({ label, url }) => `<a href="${escapeHtml(url)}" style="color:#23605c;text-decoration:underline">${escapeHtml(label)}</a>`).join('&nbsp;&nbsp;·&nbsp;&nbsp;');
  const html = `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>${escapeHtml(copy.subject)}</title>
<style>
  @media(max-width:620px){.arty-outer{padding:14px 10px!important}.arty-pad{padding-left:22px!important;padding-right:22px!important}.arty-title{font-size:38px!important}.arty-footer{padding-left:14px!important;padding-right:14px!important}}
</style></head>
<body style="margin:0;padding:0;background:#f4efe7;font-family:Arial,sans-serif;color:#2f2924">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(copy.invitation)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f4efe7" style="width:100%;background:#f4efe7">
<tr><td class="arty-outer" align="center" style="padding:26px 14px 22px">
<!--[if mso]><table role="presentation" width="590" align="center" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#fffdfa" style="width:100%;max-width:590px;background:#fffdfa;border:1px solid #e5d9c9;border-radius:20px;border-collapse:separate;overflow:hidden">
  <tr><td align="center" bgcolor="#fffdfa" style="padding:16px 18px">
    <a href="${escapeHtml(site)}" style="color:#23554d;text-decoration:none;font-weight:bold">
      <img src="${escapeHtml(site)}/logoarty.png" width="56" alt="ARTY!" style="width:56px;height:auto;vertical-align:middle;border:0">
      <span style="padding-left:6px;font:700 17px Georgia,serif;vertical-align:middle">Création</span>
    </a></td></tr>
  <tr><td height="5" bgcolor="#e98136" style="height:5px;font-size:0;line-height:0">&nbsp;</td></tr>
  <tr><td class="arty-pad" bgcolor="#154846" align="center" style="padding:32px 38px 34px;background:#154846">
    <h1 class="arty-title" style="font:normal 47px/1.06 Georgia,serif;letter-spacing:-1px;color:#fff9ed;margin:0">${copy.heading}</h1>
    <p style="margin:17px 0 0;color:#ffd1a9;font-size:11px;letter-spacing:1.45px;text-transform:uppercase;font-weight:bold">${copy.attended}</p>
    <p style="margin:5px 0 0;color:#fff9ed;font:normal 21px/1.3 Georgia,serif">${escapeHtml(eventTitle)}</p>
  </td></tr>
  <tr><td class="arty-pad" style="padding:24px 38px 20px">
    <p style="margin:0 0 7px;font-size:15px;line-height:1.5"><strong>${escapeHtml(greeting)}</strong></p>
    <p style="margin:0;color:#534840;font-size:15px;line-height:1.6">${copy.intro}</p>
  </td></tr>
  <tr><td class="arty-pad" style="padding:0 38px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#fbf5eb" style="background:#fbf5eb;border:1px solid #eadac6;border-radius:13px">
    <tr><td align="center" style="padding:20px 8px">
      <h2 style="margin:0;color:#154846;font:normal 24px/1.2 Georgia,serif">${copy.rate}</h2>
      <p style="margin:7px 0 14px;color:#635248;font-size:13px;line-height:1.4">${copy.invitation}</p>
      <table role="presentation" align="center" cellspacing="0" cellpadding="0"><tr>${stars}</tr></table>
      <p style="margin:12px 0 0;font-size:13px;line-height:1.4"><a href="${escapeHtml(reviewUrl)}" style="color:#245f59;font-weight:bold;text-decoration:underline">${copy.comment}</a></p>
    </td></tr>
    </table>
  </td></tr>
  <tr><td class="arty-pad" align="center" style="padding:22px 38px 25px">
    <p style="margin:0 0 10px;color:#534840;font-size:14px;line-height:1.5">${copy.next}</p>
    <table role="presentation" align="center" cellspacing="0" cellpadding="0"><tr><td align="center" bgcolor="#154846" style="border-radius:7px;mso-padding-alt:11px 16px">
      <a href="${escapeHtml(eventsUrl)}" style="display:inline-block;color:#ffffff;font-weight:bold;font-size:13px;line-height:1.4;padding:11px 16px;text-decoration:none;mso-padding-alt:0">${copy.events} &rarr;</a>
    </td></tr></table>
  </td></tr>
  <tr><td class="arty-footer" align="center" bgcolor="#eee7dc" style="padding:16px 28px;background:#eee7dc;color:#61544b;font-size:12px;line-height:1.55">
    <strong style="color:#342a23">ARTY Création</strong><br>${escapeHtml(address)}<br>
    <a href="mailto:${escapeHtml(contact)}" style="color:#23605c">${escapeHtml(contact)}</a>
    ${socialLinks ? `<p style="margin:7px 0 0">${socialLinks}</p>` : ''}
    <p style="margin:7px 0 0">${copy.footer} <a href="${escapeHtml(unsubscribeUrl)}" style="color:#23605c">${copy.unsubscribe}</a></p>
  </td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
  const text = [
    greeting, copy.subject, copy.intro, copy.rate, ...copy.scale.map((label, i) => `${label} — ${reviewUrl}&rating=${i + 1}`),
    `${copy.comment} — ${reviewUrl}`, `${copy.events} — ${eventsUrl}`, 'ARTY Création', address, contact,
    ...socials.map(({ label, url }) => `${label} — ${url}`), copy.footer, `${copy.unsubscribe} — ${unsubscribeUrl}`
  ].join('\n');
  return { subject: (test ? (fr ? '[ESSAI] ' : '[TEST] ') : '') + copy.subject, html, text };
}

module.exports = { renderEmail, escapeHtml, sampleEvent };
