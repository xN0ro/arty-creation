'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {oauthConfig,createOAuth,authorization,SCOPE,REDIRECT}=require('../gallery-oauth');
const config={...oauthConfig({ARTY_GALLERY_CLIENT_ID:'example.apps.googleusercontent.com',ARTY_GALLERY_CLIENT_SECRET:'fixture-secret',ARTY_GALLERY_GOOGLE_EMAIL:'gallery@example.test'}),folderId:'folder-id-123'};
test('authorization requests offline read-only Drive access, state and PKCE',()=>{
 const url=new URL(authorization(config,'state','verifier'));
 assert.equal(url.searchParams.get('redirect_uri'),REDIRECT);
 assert.equal(url.searchParams.get('access_type'),'offline');
 assert.equal(url.searchParams.get('state'),'state');
 assert.equal(url.searchParams.get('code_challenge_method'),'S256');
 assert(url.searchParams.get('scope').includes(SCOPE));
});
test('only the designated verified account with folder access can connect; token persists encrypted',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arty-gallery-oauth-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let email='wrong@example.test',folderOK=true;
 const fetcher=async url=>{
   const payload=url.includes('/token')?{access_token:'access-token',refresh_token:'private-refresh-token',scope:SCOPE,expires_in:3600}:url.includes('/userinfo')?{email,email_verified:true}:{id:config.folderId,mimeType:'application/vnd.google-apps.folder'};
   return {ok:folderOK||!url.includes('/drive/v3'),json:async()=>payload};
 };
 const oauth=createOAuth(config,dir,fetcher);
 await assert.rejects(oauth.exchange('code','verifier'),{code:'wrong_google_account'});
 email=config.email;folderOK=false;
 await assert.rejects(oauth.exchange('code','verifier'),{code:'drive_access_denied'});
 folderOK=true;oauth.save(await oauth.exchange('code','verifier'));
 assert(oauth.connected());
 assert(!fs.readFileSync(path.join(dir,'gallery-oauth.enc'),'utf8').includes('private-refresh-token'));
 assert.equal(await createOAuth(config,dir,fetcher).bearer(),'access-token');
 assert.equal(createOAuth({...config,folderId:'other-folder'},dir,fetcher).connected(),false);
 oauth.clear();assert.equal(createOAuth(config,dir,fetcher).connected(),false);
});
