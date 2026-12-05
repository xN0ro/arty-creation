'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const VERSION = 2;
const COOKIE = 'arty_privacy_v2';
const secret = process.env.ARTY_PRIVACY_CONSENT_KEY || randomBytes(32);
const sign = value => createHmac('sha256',secret).update(value).digest('base64url');

function preferences(req) {
  const cookie = String(req.headers.cookie || '').split(';').map(value=>value.trim())
    .find(value=>value.startsWith(COOKIE+'='));
  const [value, signature] = (cookie?.slice(COOKIE.length+1) || '').split('.');
  const defaultChoice = {version:VERSION,analytics:false,marketing:false};
  if (!/^[a-z0-9_-]{15,500}$/i.test(value) || !/^[a-z0-9_-]{43}$/i.test(signature || '')) return defaultChoice;
  if (!timingSafeEqual(Buffer.from(sign(value)),Buffer.from(signature))) return defaultChoice;
  try {
    const data=JSON.parse(Buffer.from(value,'base64url'));
    if (data.version===VERSION && data.expires > Date.now()) {
      return {version:VERSION,analytics:data.analytics===true,marketing:data.marketing===true,recordedAt:data.recordedAt};
    }
  } catch {}
  return defaultChoice;
}

function savePreferences(req,res) {
  const {version,analytics,marketing}=req.body || {};
  if (version!==VERSION || typeof analytics!=='boolean' || typeof marketing!=='boolean') {
    return res.status(400).json({error:'Invalid privacy preferences'});
  }
  const recordedAt=new Date().toISOString();
  const value=Buffer.from(JSON.stringify({version,analytics,marketing,recordedAt,expires:Date.now()+24*60*60*1000})).toString('base64url');
  res.set('Cache-Control','no-store').cookie(COOKIE,value+'.'+sign(value),{
    httpOnly:true,sameSite:'lax',secure:req.secure,path:'/'
  }).json({version,analytics,marketing,recordedAt});
}

function attribution(req,marketingCore,value) {
  const choice=preferences(req);
  if (!choice.marketing) return {};
  const current=marketingCore.normalizeAttribution(value);
  for (const touch of [current.firstTouch,current.lastTouch]) {
    if (!touch) continue;
    // Use campaign information for internal attribution. Never keep ad click IDs,
    // search terms or arbitrary landing/referring paths in commercial records.
    for (const key of ['fbclid','gclid','msclkid','term','content','landingPage','referrer']) delete touch[key];
  }
  return Object.keys(current).length ? {...current,consentVersion:choice.version,consentRecordedAt:choice.recordedAt} : {};
}

module.exports={VERSION,preferences,savePreferences,attribution};
