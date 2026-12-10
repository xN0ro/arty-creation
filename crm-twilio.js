'use strict';

const {createHmac,timingSafeEqual,randomBytes}=require('node:crypto');
const bus=/^\+1[2-9]\d{2}[2-9]\d{6}$/;
const prefix='/api/crm-provider/twilio';
const statuses={
  sms:['submitting','uncertain','accepted','queued','sending','sent','delivered','undelivered','failed'],
  call:['initiated','ringing','in-progress','completed','missed','busy','failed','no-answer','canceled'],
};
function number(raw){
  if(typeof raw!=='string'||!/^[+()\d .-]{7,24}$/.test(raw.trim()))return '';
  const digits=raw.replace(/\D/g,'');
  const normalized=digits.length===10?'+1'+digits:digits.length===11?'+'+digits:'';
  return bus.test(normalized)?normalized:'';
}
const sid=(raw,type)=>typeof raw==='string'&&new RegExp('^'+type+'[0-9a-f]{32}$','i').test(raw);
const sha=(algorithm,key,value,encoding)=>createHmac(algorithm,key).update(value,'utf8').digest(encoding);
const id=raw=>/^[A-Za-z0-9_-]{1,60}$/.test(String(raw))?'arty-'+String(raw):'';
function config(env=process.env){
  const read=key=>String(env['ARTY_COMMS_'+key]||'').trim();
  const mode=read('MODE');
  if(mode!=='twilio'&&!(mode==='mock'&&env.NODE_ENV!=='production'&&env.RENDER!=='true'))return null;
  const lines=[...new Set(read('NUMBERS').split(',').map(number).filter(Boolean))];
  if(!lines.length&&mode==='mock')lines.push('+15145550100');
  const account=read('ACCOUNT_SID'),auth=read('AUTH_TOKEN'),apiKey=read('API_KEY_SID'),secret=read('API_KEY_SECRET'),application=read('VOICE_APPLICATION_SID');
  let origin='';
  try{
    const url=new URL(read('WEBHOOK_ORIGIN'));
    if(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/')origin=url.origin;
  }catch{}
  if(mode==='twilio'&&(!origin||!sid(account,'AC')||!auth||!lines.length))return null;
  const approved=mode==='mock'||read('LIVE_APPROVED')==='1';
  const outbound=mode==='mock'||approved&&read('OUTBOUND_ENABLED')==='1';
  const voice=mode==='mock'||approved&&sid(apiKey,'SK')&&Boolean(secret)&&sid(application,'AP');
  return {mode,lines,account,auth,apiKey,secret,application,origin,approved,outbound,voice,
    primary:lines[0],routing:read('ROUTING_USER'),voicemail:mode==='mock'||read('VOICEMAIL_ENABLED')==='1',
    identityLink:read('IDENTITY_URL').startsWith('https://')?read('IDENTITY_URL'):'',
  };
}

function signature(token,url,body){
  const pairs=[];
  for(const key of Object.keys(body||{}).sort()){
    const values=[...new Set([body[key]].flat())].sort();
    if(values.some(value=>typeof value!=='string'))return '';
    for(const value of values)pairs.push(key+value);
  }
  return sha('sha1',token,url+pairs.join(''),'base64');
}
function verified(req,cfg){
  if(!cfg?.approved||cfg.mode!=='twilio'||!req.is('application/x-www-form-urlencoded')||req.body.AccountSid!==cfg.account)return false;
  const supplied=Buffer.from(req.get('X-Twilio-Signature')||'','utf8');
  const expected=Buffer.from(signature(cfg.auth,cfg.origin+req.originalUrl,req.body),'utf8');
  return expected.length>0&&expected.length===supplied.length&&timingSafeEqual(expected,supplied);
}
const json64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
function token(cfg,user){
  const identity=id(user),now=Math.floor(Date.now()/1000);
  if(!identity||!cfg?.voice)return '';
  if(cfg.mode==='mock')return 'mock:'+identity;
  const grants={identity,voice:{incoming:{allow:true},...(cfg.outbound&&{outgoing:{application_sid:cfg.application}})}};
  const start=json64({typ:'JWT',alg:'HS256',cty:'twilio-fpa;v=1'})+'.'+json64({
    jti:cfg.apiKey+'-'+now+'-'+randomBytes(5).toString('hex'),iss:cfg.apiKey,sub:cfg.account,iat:now,exp:now+600,grants,
  });
  return start+'.'+sha('sha256',cfg.secret,start,'base64url');
}
const authHeader=cfg=>({Authorization:'Basic '+Buffer.from(cfg.account+':'+cfg.auth).toString('base64')});
const endpoint=cfg=>'https://api.twilio.com/2010-04-01/Accounts/'+cfg.account;
async function send(cfg,{id,from,to,body}){
  if(cfg.mode==='mock')return {sid:'SM'+randomBytes(16).toString('hex'),status:'delivered'};
  const response=await fetch(endpoint(cfg)+'/Messages.json',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{...authHeader(cfg),'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({From:from,To:to,Body:body,StatusCallback:cfg.origin+prefix+'/delivery?id='+encodeURIComponent(id)}),
  });
  if(!response.ok)throw Object.assign(new Error('Provider rejected SMS'),{definitive:response.status>=400&&response.status<500});
  const result=await response.json();
  if(!sid(result.sid,'SM'))throw new Error('Missing provider receipt');
  return {sid:result.sid,status:statuses.sms.includes(result.status)?result.status:'accepted'};
}
async function recording(cfg,recordingId){
  if(cfg?.mode!=='twilio'||!cfg.approved||!sid(recordingId,'RE'))return null;
  let response=await fetch(endpoint(cfg)+'/Recordings/'+recordingId+'.mp3',{headers:authHeader(cfg),redirect:'manual',signal:AbortSignal.timeout(12000)});
  if([301,302,303,307,308].includes(response.status)){
    const url=new URL(response.headers.get('location'),endpoint(cfg));
    if(url.protocol!=='https:'||url.username||url.password||
      !['media.twiliocdn.com','api.twilio.com'].includes(url.hostname))return null;
    response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
  }
  if(!response.ok||!response.body)return null;
  const parts=[];
  let size=0;
  for await(const part of response.body){size+=part.length;if(size>10*1024*1024)return null;parts.push(part);}
  return Buffer.concat(parts,size);
}
const xml=value=>String(value||'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'})[char]);
module.exports={config,number,sid,signature,verified,token,send,recording,xml,id,prefix,statuses};
