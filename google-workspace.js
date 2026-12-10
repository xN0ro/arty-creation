'use strict';

const crypto=require('node:crypto');
const { SalesError,invalid }=require('./crm-sales-fields');

const scopes={
  send:'https://www.googleapis.com/auth/gmail.send',
  sync:'https://www.googleapis.com/auth/gmail.readonly',
  calendar:'https://www.googleapis.com/auth/calendar.events',
};
const calendarListScope='https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const featureScopes=features=>[...features.map(key=>scopes[key]),...(features.includes('calendar')?[calendarListScope]:[])];
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const random=()=>crypto.randomBytes(32).toString('base64url');

class ProviderError extends Error {
  constructor(status,reason='') { super('Google Workspace request failed'); this.statusCode=status; this.reason=reason; }
}

function config() {
  const read=name=>String(process.env['ARTY_WORKSPACE_'+name]||'').trim();
  // Reusing the site's existing Calendar OAuth app requires explicit approval.
  // Never silently mix the client ID and secret of two different OAuth apps.
  const explicitId=read('CLIENT_ID'),explicitSecret=read('CLIENT_SECRET');
  const reuse=read('REUSE_CALENDAR_CLIENT')==='1'&&!explicitId&&!explicitSecret;
  const clientId=reuse?String(process.env.GOOGLE_CALENDAR_CLIENT_ID||'').trim():explicitId;
  const secret=reuse?String(process.env.GOOGLE_CALENDAR_CLIENT_SECRET||'').trim():explicitSecret;
  const domain=read('DOMAIN').toLowerCase();
  const redirect=read('REDIRECT_URI'), keys=new Map();
  try {
    for (const entry of read('TOKEN_KEYS').split(',').filter(Boolean)) {
      const [id,raw,...extra]=entry.trim().split(':');
      if (!/^[A-Za-z0-9_-]{1,24}$/.test(id)||extra.length||keys.has(id)||!/^[A-Za-z0-9+/]{43}=$/.test(raw||'')) return null;
      const buffer=Buffer.from(raw,'base64');
      if (buffer.length!==32) return null;
      keys.set(id,buffer);
    }
    const url=new URL(redirect);
    if (!clientId||!secret||!/^[a-z0-9.-]+\.[a-z]{2,24}$/.test(domain)||!keys.size||url.protocol!=='https:'||
        url.username||url.password||url.search||url.hash||url.pathname!=='/api/google-workspace/oauth/callback') return null;
    return {clientId,secret,domain,redirect,origin:url.origin,keys,syncAllowed:read('ALLOW_GMAIL_SYNC')==='1',sendEnabled:read('SEND_ENABLED')==='1'};
  } catch { return null; }
}

function seal(cfg,owner,purpose,value) {
  const [[id,key]]=cfg.keys;
  const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(JSON.stringify([id,owner,purpose])));
  const encoded=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
  return [id,...[iv,cipher.getAuthTag(),encoded].map(buffer=>buffer.toString('base64url'))].join('.');
}

function unseal(cfg,owner,purpose,value) {
  const [id,iv,tag,data,...extra]=String(value||'').split('.');
  if (extra.length||!data||!cfg.keys.has(id)) throw new ProviderError(401,'reconnect');
  try {
    const decipher=crypto.createDecipheriv('aes-256-gcm',cfg.keys.get(id),Buffer.from(iv,'base64url'));
    decipher.setAAD(Buffer.from(JSON.stringify([id,owner,purpose])));
    decipher.setAuthTag(Buffer.from(tag,'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data,'base64url')),decipher.final()]).toString('utf8');
  } catch { throw new ProviderError(401,'reconnect'); }
}

function choose(cfg,features) {
  if (!Array.isArray(features)||!features.length||features.length>3||new Set(features).size!==features.length||
      features.some(key=>!Object.hasOwn(scopes,key))||(!cfg.syncAllowed&&features.includes('sync'))) invalid();
  return features.slice().sort();
}

function authorization(cfg,features,email,consent) {
  const q=new URLSearchParams({
    client_id:cfg.clientId,redirect_uri:cfg.redirect,response_type:'code',scope:['openid','email',...featureScopes(features)].join(' '),
    access_type:'offline',prompt:'consent',hd:cfg.domain,login_hint:email,state:consent.state,nonce:consent.nonce,
    code_challenge:Buffer.from(hash(consent.verifier),'hex').toString('base64url'),code_challenge_method:'S256',
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?'+q.toString();
}

async function data(url,options={}) {
  try {
    const response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(12000)});
    const parts=[];
    let count=0;
    for await (const chunk of response.body || []) {
      count+=chunk.length;
      if (count>6*1024*1024) throw new ProviderError(502,'oversized_response');
      parts.push(chunk);
    }
    const payload=count?JSON.parse(Buffer.concat(parts,count).toString('utf8')):{};
    if (!response.ok) throw new ProviderError(response.status,payload?.error==='invalid_grant'?'reconnect':'provider_rejected');
    return payload;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(0,'provider_unavailable');
  }
}

function form(path,values) {
  return data('https://oauth2.googleapis.com'+path,{
    method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(values),
  });
}

let certificates={ until:0,keys:[] };
async function keyFor(kid) {
  if (Date.now()>=certificates.until || !certificates.keys.some(key=>key.kid===kid)) {
    const result=await data('https://www.googleapis.com/oauth2/v3/certs');
    if (!Array.isArray(result.keys)) throw new ProviderError(401,'identity_invalid');
    certificates={until:Date.now()+600000,keys:result.keys};
  }
  return certificates.keys.find(key=>key.kid===kid&&key.kty==='RSA'&&(!key.use||key.use==='sig'));
}

async function identity(cfg,raw,nonceHash,email) {
  try {
    if (typeof raw!=='string'||raw.length>16000) throw new Error();
    const parts=raw.split('.');
    if (parts.length!==3||parts.some(part=>!/^[A-Za-z0-9_-]+$/.test(part))) throw new Error();
    const [head,body,signature]=parts;
    const decode=encoded=>JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
    const header=decode(head), claims=decode(body);
    if (header.alg!=='RS256'||typeof header.kid!=='string'||header.kid.length>128) throw new Error();
    const jwk=await keyFor(header.kid);
    if (!jwk||!crypto.verify('RSA-SHA256',Buffer.from(head+'.'+body),crypto.createPublicKey({key:jwk,format:'jwk'}),Buffer.from(signature,'base64url'))) throw new Error();
    const now=Math.floor(Date.now()/1000);
    if (!['accounts.google.com','https://accounts.google.com'].includes(claims.iss)||claims.aud!==cfg.clientId||
        (claims.azp&&claims.azp!==cfg.clientId)||!Number.isFinite(claims.exp)||claims.exp<=now||
        !Number.isFinite(claims.iat)||claims.iat>now+60||claims.iat<now-900||claims.hd!==cfg.domain||
        claims.email_verified!==true||typeof claims.email!=='string'||claims.email.trim().toLowerCase()!==email||
        typeof claims.sub!=='string'||!/^[A-Za-z0-9_-]{1,255}$/.test(claims.sub)||typeof claims.nonce!=='string'||hash(claims.nonce)!==nonceHash) throw new Error();
    return claims.sub;
  } catch {
    throw new SalesError(403,'Google must verify the Workspace account that matches your staff email.', 'Google doit vérifier le compte Workspace correspondant à votre courriel d’équipe.');
  }
}

async function exchange(cfg,state,code,email) {
  const result=await form('/token',{client_id:cfg.clientId,client_secret:cfg.secret,redirect_uri:cfg.redirect,
    grant_type:'authorization_code',code,code_verifier:unseal(cfg,state.user_id,'pkce',state.verifier)});
  const verified=await identity(cfg,result.id_token,state.nonce_hash,email);
  const requested=featureScopes(state.features);
  const allowed=['email','openid','https://www.googleapis.com/auth/userinfo.email',...requested];
  const issued=String(result.scope||'').split(/\s+/).filter(Boolean);
  if (typeof result.refresh_token!=='string'||!result.refresh_token||result.refresh_token.length>8000||
      requested.some(scope=>!issued.includes(scope))||issued.some(scope=>!allowed.includes(scope))) {
    throw new SalesError(403,'Google did not grant the requested Workspace permissions. Reconnect and approve them.', 'Google n’a pas accordé les autorisations Workspace demandées. Reconnectez-vous et approuvez-les.');
  }
  return { sub:verified, credential:seal(cfg,state.user_id,'refresh:'+verified,result.refresh_token) };
}

function refresh(cfg,connection) {
  return form('/token',{client_id:cfg.clientId,client_secret:cfg.secret,grant_type:'refresh_token',
    refresh_token:unseal(cfg,connection.user_id,'refresh:'+connection.google_sub,connection.credential)});
}

function revoke(cfg,connection) {
  return form('/revoke',{token:unseal(cfg,connection.user_id,'refresh:'+connection.google_sub,connection.credential)});
}

function api(service,path,token,method='GET',payload,options={}) {
  const url=(service==='gmail'?'https://gmail.googleapis.com/gmail/v1/users/me':'https://www.googleapis.com/calendar/v3')+path;
  return data(url,{method,headers:{Authorization:'Bearer '+token,...(payload===undefined?{}:{'Content-Type':'application/json'}),
    ...(options.etag&&{'If-Match':options.etag})},
    ...(payload===undefined?{}:{body:JSON.stringify(payload)})});
}

module.exports={ config, choose, seal, unseal, hash, random, authorization, exchange, refresh, revoke, api, ProviderError };
