'use strict';

const operationRetryMs = 23 * 60 * 60 * 1000;
const cents = amount => Math.round(Number(amount) * 100);

function validIntent(intent, { reference, amount, ownerKey, ownerId, mode, allowUnlinked = false }) {
  if (!intent?.id || (reference ? reference !== intent.id : !allowUnlinked)) return false;
  const owner = intent.metadata?.[ownerKey];
  if ((owner != null && String(owner) !== String(ownerId)) || (!reference && String(owner) !== String(ownerId))) return false;
  if ((mode === 'live' || mode === 'test') && typeof intent.livemode === 'boolean' && (mode === 'live') !== intent.livemode) return false;
  const expected = cents(amount);
  return Number.isSafeInteger(expected) && expected > 0 && intent.amount === expected && intent.currency === 'cad' &&
    (intent.status !== 'succeeded' || intent.amount_received === expected);
}

function canRetryOperation(createdAt, now = Date.now()) {
  const started = Date.parse(createdAt);
  return Number.isFinite(started) && now - started < operationRetryMs;
}

const confirmedPayment = order => !!(order.paymentCapturedAt || ['paid','refund_needed','refund_pending','refunded'].includes(order.paymentStatus));
const canFulfill = order => !!order && order.paymentStatus === 'paid' && order.status !== 'annulée' && order.status !== 'remboursée' && !order.paymentResolution?.required;

module.exports = { validIntent, canRetryOperation, confirmedPayment, canFulfill, cents };
