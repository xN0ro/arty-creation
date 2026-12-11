'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const SCOPE='https://www.googleapis.com/auth/drive.readonly';
const REDIRECT='https://creationarty.com/api/admin/gallery/oauth/callback';
const COOKIE='__Secure-arty-gallery-oauth';
const fail=code=>Object.assign(new Error(code),{code});
const random=()=>crypto.randomBytes(32).toString('base64url');
const hash=value=>crypto.createHash('sha256').update(value).digest('base64url');
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
function oauthConfig(env){
  const clientId=String(env.ARTY_GALLERY_CLIENT_ID||'').trim(),secret=String(env.ARTY_GALLERY_CLIENT_SECRET||'').trim();
  const email=String(env.ARTY_GALLERY_GOOGLE_EMAIL||'').trim().toLowerCase();
  if(!clientId&&!secret&&!email)return null;
  if(!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)||!secret||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.endsWith('.gserviceaccount.com'))throw fail('invalid_oauth_configuration');
  return {clientId,secret,email,redirectUri:REDIRECT};
}
function createOAuth(config,directory,fetcher=global.fetch){
  const file=path.join(directory,'gallery-oauth.enc');
  const key=crypto.createHash('sha256').update('arty-gallery-oauth-v1:'+config.secret).digest();
  const aad=Buffer.from(config.clientId+'\n'+config.email+'\n'+config.folderId);
  let refreshToken='',accessToken='',expiresAt=0;
  try{
    const [iv,tag,ciphertext]=JSON.parse(fs.readFileSync(file,'utf8'));
    const dec=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64'));
    dec.setAAD(aad);dec.setAuthTag(Buffer.from(tag,'base64'));
    refreshToken=Buffer.concat([dec.update(Buffer.from(ciphertext,'base64')),dec.final()]).toString('utf8');
  }catch{}
  function save(token){
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(aad);
    const ciphertext=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify([iv,cipher.getAuthTag(),ciphertext].map(x=>x.toString('base64'))),{mode:0o600});
    fs.renameSync(tmp,file);refreshToken=token;accessToken='';expiresAt=0;
  }
  function clear(){
    refreshToken='';accessToken='';expiresAt=0;
    try{fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  async function tokenRequest(fields){
    let response;
    try{response=await fetcher('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...fields,client_id:config.clientId,client_secret:config.secret}),signal:AbortSignal.timeout(20_000),redirect:'error'});}
    catch{throw fail('drive_request_failed');}
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw fail(['invalid_grant','invalid_client','unauthorized_client'].includes(data.error)?'google_auth_failed':'drive_request_failed');
    if(typeof data.access_token!=='string'||!data.access_token)throw fail('google_auth_failed');
    return data;
  }
  async function bearer(){
    if(!refreshToken)throw fail('google_auth_failed');
    if(accessToken&&Date.now()<expiresAt)return accessToken;
    const data=await tokenRequest({grant_type:'refresh_token',refresh_token:refreshToken});
    accessToken=data.access_token;expiresAt=Date.now()+Math.max(0,Math.min(Number(data.expires_in)||0,3600)-60)*1000;
    return accessToken;
  }
  async function exchange(code,verifier){
    const data=await tokenRequest({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:config.redirectUri});
    if(typeof data.refresh_token!=='string'||!data.refresh_token||!String(data.scope||'').split(/\s+/).includes(SCOPE))throw fail('missing_drive_consent');
    const options={headers:{Authorization:'Bearer '+data.access_token},signal:AbortSignal.timeout(20_000),redirect:'error'};
    const user=await fetcher('https://openidconnect.googleapis.com/v1/userinfo',options);
    if(!user.ok)throw fail('google_auth_failed');
    const profile=await user.json();
    if(profile.email_verified!==true||String(profile.email||'').toLowerCase()!==config.email)throw fail('wrong_google_account');
    const folder=await fetcher('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(config.folderId)+'?supportsAllDrives=true&fields=id,mimeType,trashed',options);
    if(!folder.ok)throw fail('drive_access_denied');
    const info=await folder.json();
    if(info.id!==config.folderId||info.mimeType!=='application/vnd.google-apps.folder'||info.trashed)throw fail('drive_access_denied');
    return data.refresh_token;
  }
  return {connected:()=>Boolean(refreshToken),save,clear,bearer,exchange,invalidate:()=>{accessToken='';expiresAt=0;}};
}
function authorization(config,state,verifier){
  return 'https://accounts.google.com/o/oauth2/v2/auth?'+new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',access_type:'offline',prompt:'consent select_account',scope:'openid email '+SCOPE,state,code_challenge:hash(verifier),code_challenge_method:'S256',login_hint:config.email});
}
function installOAuth(app,{config,oauth,gallery,fullAdminOnly,rateLimit,sessionValid}){
  if(!config||!oauth)return;
  const pending=new Map(),pathName='/api/admin/gallery/oauth/callback';
  const cookieOptions={httpOnly:true,secure:true,sameSite:'lax',path:pathName};
  const finish=(res,result)=>res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}).redirect(303,'/?adminTab=gallery&galleryOAuth='+result+'#/admin');
  app.post('/api/admin/gallery/oauth/start',fullAdminOnly,rateLimit,(req,res)=>{
    if(!req.session?.tokenHash||req.session.audience==='crm')return res.sendStatus(403);
    const now=Date.now();
    for(const [state,entry] of pending)if(entry.expires<now||entry.owner===req.session.tokenHash)pending.delete(state);
    if(pending.size>=20)return res.sendStatus(429);
    const state=random(),browser=random(),verifier=random();
    pending.set(state,{browser:hash(browser),verifier,owner:req.session.tokenHash,expires:now+10*60_000});
    res.cookie(COOKIE,browser,{...cookieOptions,maxAge:10*60_000});
    res.set('Cache-Control','no-store').json({url:authorization(config,state,verifier)});
  });
  app.get(pathName,async(req,res)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    const state=typeof req.query.state==='string'?req.query.state:'';
    const entry=pending.get(state);
    const browser=String(req.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
    if(!entry||entry.expires<Date.now()||!browser||!equal(entry.browser,hash(browser)))return finish(res,'invalid_state');
    pending.delete(state);res.clearCookie(COOKIE,cookieOptions);
    if(!sessionValid(entry.owner)||req.query.error||typeof req.query.code!=='string')return finish(res,'cancelled');
    if(gallery.status().running)return finish(res,'busy');
    try{
      const token=await oauth.exchange(req.query.code,entry.verifier);
      if(!sessionValid(entry.owner)||gallery.status().running)return finish(res,'cancelled');
      oauth.save(token);
      void gallery.sync();
      return finish(res,'connected');
    }catch(e){
      const code=['wrong_google_account','drive_access_denied','missing_drive_consent','google_auth_failed'].includes(e.code)?e.code:'connection_failed';
      return finish(res,code);
    }
  });
  app.post('/api/admin/gallery/oauth/disconnect',fullAdminOnly,rateLimit,(_req,res)=>{
    if(gallery.status().running)return res.sendStatus(409);
    try{oauth.clear();gallery.hide();pending.clear();return res.set('Cache-Control','no-store').json(gallery.status());}
    catch{return res.sendStatus(503);}
  });
}
module.exports={oauthConfig,createOAuth,authorization,installOAuth,SCOPE,REDIRECT};
