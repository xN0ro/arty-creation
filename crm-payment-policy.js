'use strict';

// Reuse the website Stripe configuration, but never silently promote a
// test-only CRM to live financial writes. No provider calls happen here.
function paymentMode(mode,env=process.env){
 if(env.ARTY_CRM_QUOTE_PAYMENTS!=='1')return '';
 if(mode==='test'){
   if(String(env.PAYMENT_PROVIDER||'').toLowerCase()!=='stripe'||
      !/^(sk|rk)_test_[A-Za-z0-9_]+$/.test(env.STRIPE_SECRET_KEY||'')||
      !/^pk_test_[A-Za-z0-9_]+$/.test(env.STRIPE_PUBLISHABLE_KEY||'')||
      (env.STRIPE_MODE&&env.STRIPE_MODE!=='test'))return '';
   return 'test';
 }
 if(mode!=='live'||env.NODE_ENV!=='production'||env.ARTY_CRM_SYNTHETIC_REVIEW==='1'||
    env.ARTY_CRM_LIVE_PAYMENTS_APPROVED!=='1')return '';
 if(String(env.PAYMENT_PROVIDER||'').toLowerCase()!=='stripe'||
    !/^(sk|rk)_live_[A-Za-z0-9_]+$/.test(env.STRIPE_SECRET_KEY||'')||
    !/^pk_live_[A-Za-z0-9_]+$/.test(env.STRIPE_PUBLISHABLE_KEY||'')||
    !/^whsec_[A-Za-z0-9_]+$/.test(env.STRIPE_WEBHOOK_SECRET||'')||
    (env.STRIPE_MODE&&env.STRIPE_MODE!=='live'))return '';
 try{
   const url=new URL(env.ARTY_PUBLIC_URL||'');
   if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)return '';
 }catch{return '';}
 return 'live';
}
function eventModeMatches(request,mode){
 const expected=request.crmQuotePaymentEnvironment||(request.crmTestQuote?'test':'');
 return !expected||expected===mode;
}
module.exports={paymentMode,eventModeMatches};