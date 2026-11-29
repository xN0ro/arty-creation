'use strict';

const sampleEvent = { title: 'Brunch artistique à l’aquarelle', translations: { en: { title: 'Watercolour Art Brunch' } } };

const templates = {
  fr: {
    subject: 'Merci d’avoir créé avec nous · {{eventName}}', heading: 'Merci d’avoir créé avec nous !',
    greeting: 'Bonjour {{firstName}},',
    body: 'Quel plaisir de vous retrouver autour d’une table, pinceaux en main. Merci d’avoir partagé ce moment avec nous.',
    reviewHeading: 'Comment s’est passé votre atelier ?', reviewPrompt: 'Choisissez une note pour nous raconter votre expérience.',
    reviewLink: 'Laisser un commentaire', signOff: 'L’équipe ARTY Création'
  },
  en: {
    subject: 'Thank you for creating with us · {{eventName}}', heading: 'Thank you for creating with us!',
    greeting: 'Hi {{firstName}},',
    body: 'It was a joy to gather around the table, paintbrushes in hand. Thank you for sharing that time with us.',
    reviewHeading: 'How was your workshop?', reviewPrompt: 'Choose a rating to tell us about your experience.',
    reviewLink: 'Leave a short review', signOff: 'The ARTY Création team'
  }
};
const templateFields = { subject: 160, heading: 100, greeting: 120, body: 2500, reviewHeading: 110, reviewPrompt: 180,
  reviewLink: 70, signOff: 180 };
const campaignFields = { subject: 160, heading: 100, greeting: 120, body: 4500, ctaLabel: 70, ctaUrl: 500 };

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, character => entities[character]);
}

function normalizeCopy(input, { campaign = false, event = true } = {}) {
  const fields = campaign ? campaignFields : templateFields;
  const required = campaign ? ['subject', 'heading', 'body'] : ['subject', 'heading', 'body', 'reviewHeading', 'reviewLink'];
  const copy = {};
  for (const [field, max] of Object.entries(fields)) {
    const value = input?.[field];
    if (typeof value !== 'string' || value.length > max || /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/.test(value)) return null;
    if (field !== 'body' && /[\r\n]/.test(value)) return null;
    if (required.includes(field) && !value.trim()) return null;
    const remainder = value.replace(event ? /{{(?:firstName|eventName)}}/g : /{{firstName}}/g, '');
    if (remainder.includes('{{') || remainder.includes('}}')) return null;
    if (!campaign && /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}\b)/i.test(remainder)) return null;
    copy[field] = value.trim();
  }
  if (campaign && Boolean(copy.ctaLabel) !== Boolean(copy.ctaUrl)) return null;
  if (campaign && copy.ctaUrl) {
    try {
      const parsed = new URL(copy.ctaUrl);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || /[{}]/.test(copy.ctaUrl)) return null;
      copy.ctaUrl = parsed.href;
    } catch { return null; }
  }
  return copy;
}

function renderEmail({ locale, name, eventTitle, site, address, contact, socials, reviewUrl, unsubscribeUrl,
  openUrl = '', copy: custom, campaign = false, test = false }) {
  const fr = locale !== 'en';
  const copy = Object.fromEntries(Object.entries(custom || templates[fr ? 'fr' : 'en']).map(([key, value]) => [
    key, value.replace(/{{(firstName|eventName)}}/g, (_, variable) => variable === 'firstName' ? name || (fr ? 'à vous' : 'there') : eventTitle)
  ]));
  const labels = fr ? {
    event: 'Votre atelier', unsubscribe: campaign ? 'Se désabonner' : 'Ne plus recevoir d’invitations à donner un avis', privacy: 'Confidentialité',
    footer: campaign ? 'Vous recevez les nouvelles d’ARTY à votre demande.' : 'Vous recevez ce message à la suite de votre participation à un événement.',
    tracking: campaign ? 'Avec votre accord, nous mesurons les ouvertures de ce courriel.' :
      'Avec votre accord, nous mesurons les ouvertures de ce courriel et de son lien d’avis.',
    scale: ['1 étoile sur 5', '2 étoiles sur 5', '3 étoiles sur 5', '4 étoiles sur 5', '5 étoiles sur 5']
  } : {
    event: 'Your workshop', unsubscribe: campaign ? 'Unsubscribe' : 'Stop receiving review invitations', privacy: 'Privacy',
    footer: campaign ? 'You asked to receive ARTY updates.' : 'You’re receiving this message because you attended an event with us.',
    tracking: campaign ? 'With your permission, we measure opens of this email.' :
      'With your permission, we measure opens of this email and its review link.',
    scale: ['1 star out of 5', '2 stars out of 5', '3 stars out of 5', '4 stars out of 5', '5 stars out of 5']
  };
  const ctaUrl = campaign ? copy.ctaUrl : '';
  const stars = labels.scale.map((label, index) => `
        <td width="46" align="center" bgcolor="#fff0e2" style="border-radius:9px;border:1px solid #f5dbc5;padding:0">
          <a href="${escapeHtml(reviewUrl + '&rating=' + (index + 1))}" aria-label="${label}" title="${label}" style="display:block;width:46px;line-height:46px;mso-line-height-rule:exactly;font:28px/46px Georgia,serif;text-decoration:none;color:#984714">&#9733;</a>
        </td>`).join('<td width="6" style="font-size:0">&nbsp;</td>');
  const body = copy.body.split(/\r?\n\s*\r?\n/).map(paragraph => `
    <p style="margin:0 0 10px;color:#5c4f3d;font-size:15px;line-height:1.65">${escapeHtml(paragraph).replace(/\r?\n/g, '<br>')}</p>`).join('');
  const footerSocials = campaign ? socials : [];
  const socialLinks = footerSocials.map(({ label, url }) => `<a href="${escapeHtml(url)}" style="color:#086778;text-decoration:underline">${escapeHtml(label)}</a>`).join('&nbsp;&nbsp;·&nbsp;&nbsp;');
  const privacyUrl = `${site}/?lang=${fr ? 'fr' : 'en'}#/privacy`;
  const html = `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>${escapeHtml(copy.subject)}</title>
<style>
  @media(max-width:620px){.arty-outer{padding:14px 10px!important}.arty-pad{padding-left:22px!important;padding-right:22px!important}.arty-title{font-size:37px!important}.arty-footer{padding-left:14px!important;padding-right:14px!important}}
</style></head>
<body style="margin:0;padding:0;background:#f7f3ed;font-family:Arial,sans-serif;color:#2c2418">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(campaign ? copy.subject : copy.reviewPrompt)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f7f3ed" style="width:100%;background:#f7f3ed">
<tr><td class="arty-outer" align="center" style="padding:26px 14px 22px">
<!--[if mso]><table role="presentation" width="590" align="center" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#fdfbf7" style="width:100%;max-width:590px;background:#fdfbf7;border:1px solid #e5d9c9;border-radius:20px;border-collapse:separate;overflow:hidden">
  <tr><td align="center" bgcolor="#fdfbf7" style="padding:16px 18px">
    ${campaign ? `<a href="${escapeHtml(site || '/')}" style="color:#2c2418;text-decoration:none;font-weight:bold">` : '<span>'}
      <img src="${escapeHtml(site)}/logoarty.png" width="56" alt="ARTY!" style="width:56px;height:auto;vertical-align:middle;border:0">
      <span style="padding-left:6px;font:700 17px Georgia,serif;vertical-align:middle">Création</span>
    ${campaign ? '</a>' : '</span>'}</td></tr>
  <tr><td height="5" bgcolor="#e8863a" style="height:5px;font-size:0;line-height:0">&nbsp;</td></tr>
  <tr><td class="arty-pad" bgcolor="#e8f7f9" align="center" style="padding:34px 42px 33px;background:#e8f7f9">
    <h1 class="arty-title" style="font:normal 45px/1.07 Georgia,serif;letter-spacing:-1px;color:#164e5d;margin:0;overflow-wrap:anywhere">${escapeHtml(copy.heading)}</h1>
    ${!campaign && eventTitle ? `<p style="margin:17px 0 0;color:#8e4514;font-size:11px;letter-spacing:1.45px;text-transform:uppercase;font-weight:bold">${labels.event}</p>
    <p style="margin:5px 0 0;color:#164e5d;font:normal 21px/1.3 Georgia,serif">${escapeHtml(eventTitle)}</p>` : ''}
  </td></tr>
  <tr><td class="arty-pad" style="padding:25px 38px 17px;overflow-wrap:anywhere">
    ${copy.greeting ? `<p style="margin:0 0 7px;font-size:15px;line-height:1.5"><strong>${escapeHtml(copy.greeting)}</strong></p>` : ''}
    ${body}
  </td></tr>
  ${campaign ? '' : `<tr><td class="arty-pad" style="padding:0 38px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#fff8f1" style="background:#fff8f1;border:1px solid #f1dbc6;border-radius:13px">
    <tr><td align="center" style="padding:20px 8px;overflow-wrap:anywhere">
      <h2 style="margin:0;color:#164e5d;font:normal 24px/1.2 Georgia,serif">${escapeHtml(copy.reviewHeading)}</h2>
      <p style="margin:7px 0 14px;color:#635248;font-size:13px;line-height:1.4">${escapeHtml(copy.reviewPrompt)}</p>
      <table role="presentation" align="center" cellspacing="0" cellpadding="0"><tr>${stars}</tr></table>
      <p style="margin:12px 0 0;font-size:13px;line-height:1.4"><a href="${escapeHtml(reviewUrl)}" style="color:#086778;font-weight:bold;text-decoration:underline">${escapeHtml(copy.reviewLink)}</a></p>
    </td></tr>
    </table>
  </td></tr>`}
  ${copy.signOff || ctaUrl ? `<tr><td class="arty-pad" align="center" style="padding:19px 38px 25px">
    ${copy.signOff ? `<p style="margin:0 0 10px;color:#534840;font-size:14px;line-height:1.5">${escapeHtml(copy.signOff)}</p>` : ''}
    ${ctaUrl ? `<table role="presentation" align="center" cellspacing="0" cellpadding="0"><tr><td align="center" bgcolor="#e8863a" style="border-radius:7px;mso-padding-alt:11px 16px">
      <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;color:#2c2418;font-weight:bold;font-size:13px;line-height:1.4;padding:11px 16px;text-decoration:none;mso-padding-alt:0">${escapeHtml(copy.ctaLabel)} &rarr;</a>
    </td></tr></table>` : ''}
  </td></tr>` : ''}
  <tr><td class="arty-footer" align="center" bgcolor="#f0ebe3" style="padding:16px 28px;background:#f0ebe3;color:#5c4f3d;font-size:12px;line-height:1.55">
    <strong style="color:#2c2418">ARTY Création</strong><br>${escapeHtml(address)}<br>
    <a href="mailto:${escapeHtml(contact)}" style="color:#086778">${escapeHtml(contact)}</a>
    ${socialLinks ? `<p style="margin:7px 0 0">${socialLinks}</p>` : ''}
    <p style="margin:7px 0 0">${labels.footer} <a href="${escapeHtml(unsubscribeUrl)}" style="color:#086778">${labels.unsubscribe}</a></p>
    ${openUrl ? `<p style="margin:7px 0 0">${labels.tracking} <a href="${escapeHtml(privacyUrl)}" style="color:#086778">${labels.privacy}</a></p>` : ''}
  </td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
${openUrl ? `<img src="${escapeHtml(openUrl)}" width="1" height="1" alt="" role="presentation" style="display:block;border:0;width:1px;height:1px">` : ''}
</body></html>`;
  const text = [
    copy.greeting, copy.subject, copy.body,
    ...(!campaign ? [copy.reviewHeading, ...labels.scale.map((label, i) => `${label} — ${reviewUrl}&rating=${i + 1}`),
      `${copy.reviewLink} — ${reviewUrl}`] : []),
    ctaUrl ? `${copy.ctaLabel} — ${ctaUrl}` : '', 'ARTY Création', address, contact,
    ...(openUrl ? [labels.tracking, privacyUrl] : []),
    ...footerSocials.map(({ label, url }) => `${label} — ${url}`), labels.footer, `${labels.unsubscribe} — ${unsubscribeUrl}`
  ].filter(Boolean).join('\n');
  return { subject: (test ? (fr ? '[ESSAI] ' : '[TEST] ') : '') + copy.subject.replace(/[\r\n]+/g, ' '), html, text };
}

module.exports = { renderEmail, escapeHtml, sampleEvent, templates, normalizeCopy };
