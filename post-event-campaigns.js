'use strict';

const { normalizeCopy } = require('./post-event-email');

function campaignInput(input) {
  if (typeof input?.name !== 'string' || !input.name.trim() || input.name.length > 100 || /[\r\n]/.test(input.name)) return null;
  if (!['subscribers', 'event'].includes(input.audience) || !['all', 'fr', 'en'].includes(input.language)) return null;
  const event = input.audience === 'event';
  if (event && (typeof input.eventId !== 'string' || !/^\d{1,16}$/.test(input.eventId))) return null;
  const locales = input.language === 'all' ? ['fr', 'en'] : [input.language];
  const copy = {};
  for (const locale of locales) {
    copy[locale] = normalizeCopy(input.copy?.[locale], { campaign: true, event });
    if (!copy[locale]) return null;
  }
  return { name: input.name.trim(), audience: input.audience, eventId: event ? input.eventId : '', language: input.language, copy };
}

module.exports = { campaignInput };
