'use strict';

const { canRetryOperation } = require('./stripe-reconciliation');

function createPaymentDelivery(mutate) {
  const pending = new Map();
  return function deliver(key, select, send) {
    if (pending.has(key)) return pending.get(key);
    const delivery = (async () => {
      const planned = mutate(db => {
        const target = select(db);
        if (!target) return false;
        const previous = target.state || {};
        if (['sent','requires_review'].includes(previous.status)) return false;
        const now = new Date().toISOString();
        const firstAttemptAt = previous.firstAttemptAt || now;
        if (!canRetryOperation(firstAttemptAt)) {
          target.save({...previous,status:'requires_review'});
          return {skip:true,status:'requires_review'};
        }
        const attempt = {...previous,status:'sending',firstAttemptAt,lastAttemptAt:now,attempts:Number(previous.attempts || 0) + 1};
        target.save(attempt);
        return {context:target.context,attempt};
      });
      if (!planned || planned.skip) return planned || {status:'not_needed'};
      let result;
      try { result = await send(planned.context,key); }
      catch (error) { result = {status:'failed',error:error.message}; }
      mutate(db => {
        const target = select(db,true);
        if (!target || target.state?.status === 'sent') return false;
        target.save({...planned.attempt,status:result.status,firstAttemptAt:result.status === 'not_configured' ? '' : planned.attempt.firstAttemptAt,
          providerId:result.id || '',error:result.error || '',sentAt:result.status === 'sent' ? new Date().toISOString() : ''});
      });
      return result;
    })().finally(() => pending.delete(key));
    pending.set(key,delivery);
    return delivery;
  };
}

module.exports = { createPaymentDelivery };
