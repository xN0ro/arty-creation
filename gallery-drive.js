'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');
const galleryOAuth = require('./gallery-oauth');

const FOLDER = 'application/vnd.google-apps.folder';
const IMAGE_TYPES = new Set(['image/jpeg','image/png','image/webp','image/avif','image/heic','image/heif','image/jpg','image/pjpeg','image/x-heic','image/x-heif']);
const ID = /^[a-zA-Z0-9_-]{8,200}$/;
const HASH = /^[a-f0-9]{32}$/;
const INTERVAL = 5 * 60_000;
const MAX_STALE = 30 * 60_000;
const MAX_BYTES = 30 * 1024 * 1024;
const MAX_PIXELS = 64_000_000;
const IMAGE_EXTENSION = /\.(?:jpe?g|png|webp|avif|heic|heif)$/i;
const MAX_PHOTOS = 600;
const MAX_FOLDERS = 60;
const MAX_NEW_PER_SYNC = 30;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);
const clean = value => String(value || '').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,100);
const error = code => Object.assign(new Error(code), { code });

function configuration(env = process.env) {
  const oauth=galleryOAuth.oauthConfig(env);
  if (!env.ARTY_GALLERY_FOLDER_ID && !env.ARTY_GALLERY_SERVICE_ACCOUNT_JSON && !env.ARTY_GALLERY_SERVICE_ACCOUNT_FILE && !oauth) return null;
  if (!ID.test(env.ARTY_GALLERY_FOLDER_ID || '')) throw error('invalid_folder_id');
  if(oauth)return {...oauth,folderId:env.ARTY_GALLERY_FOLDER_ID,mode:'oauth'};
  let account;
  try {
    const raw = env.ARTY_GALLERY_SERVICE_ACCOUNT_JSON || fs.readFileSync(env.ARTY_GALLERY_SERVICE_ACCOUNT_FILE || '/etc/secrets/arty-gallery-drive.json','utf8');
    account = JSON.parse(raw);
    if (account.type !== 'service_account' || !/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(account.client_email || '')) throw Error();
    const key = crypto.createPrivateKey(account.private_key);
    if(key.asymmetricKeyType !== 'rsa') throw Error();
    return { folderId:env.ARTY_GALLERY_FOLDER_ID, email:account.client_email, key, keyId:account.private_key_id || '' };
  } catch { throw error('invalid_service_account'); }
}

function createDrive(config, fetcher = global.fetch) {
  const base = 'https://www.googleapis.com/drive/v3/files';
  let token = '', expires = 0;
  async function bearer() {
    if(config.getBearer)return config.getBearer();
    if(token && Date.now() < expires) return token;
    const now = Math.floor(Date.now()/1000);
    const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const input = encode({alg:'RS256',typ:'JWT',...(config.keyId ? {kid:config.keyId} : {})}) + '.' + encode({
      iss:config.email,scope:'https://www.googleapis.com/auth/drive.readonly',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600
    });
    const assertion = input + '.' + crypto.sign('RSA-SHA256',Buffer.from(input),config.key).toString('base64url');
    const response = await fetcher('https://oauth2.googleapis.com/token',{
      method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion}),signal:AbortSignal.timeout(20_000)
    });
    if(!response.ok) throw error('google_auth_failed');
    const body = await response.json();
    if(typeof body.access_token !== 'string' || !body.access_token) throw error('google_auth_failed');
    token = body.access_token; expires = Date.now()+Math.max(0,Math.min(Number(body.expires_in)||0,3600)-60)*1000;
    return token;
  }
  async function get(url) {
    const response = await fetcher(url,{headers:{Authorization:'Bearer '+await bearer()},signal:AbortSignal.timeout(45_000),redirect:'error'});
    if(!response.ok) {
      if(response.status===401) { token=''; expires=0; config.invalidate?.(); }
      throw error(response.status===401?'google_auth_failed':response.status===403||response.status===404?'drive_access_denied':'drive_request_failed');
    }
    return response;
  }
  const fileUrl = (id, query) => {
    if(!ID.test(id)) throw error('invalid_drive_id');
    return base+'/'+encodeURIComponent(id)+'?'+new URLSearchParams(query);
  };
  return {
    async folder(id) {
      return (await get(fileUrl(id,{supportsAllDrives:'true',fields:'id,mimeType,trashed'}))).json();
    },
    async list(id) {
      if(!ID.test(id)) throw error('invalid_drive_id');
      const rows = [], seen = new Set();
      let pageToken = '';
      do {
        const q = new URLSearchParams({q:"'"+id+"' in parents and trashed = false",spaces:'drive',pageSize:'100',
          supportsAllDrives:'true',includeItemsFromAllDrives:'true',
          fields:'nextPageToken,incompleteSearch,files(id,name,mimeType,size,md5Checksum,modifiedTime,parents,trashed,capabilities(canDownload))'});
        if(pageToken) q.set('pageToken',pageToken);
        const body = await (await get(base+'?'+q)).json();
        if(body.incompleteSearch || !Array.isArray(body.files)) throw error('incomplete_drive_list');
        rows.push(...body.files);
        pageToken = body.nextPageToken || '';
        if(rows.length>3000 || (pageToken&&seen.has(pageToken)) || seen.size>=100) throw error('gallery_limit');
        if(pageToken) seen.add(pageToken);
      } while(pageToken);
      return rows;
    },
    async download(id) {
      const response = await get(fileUrl(id,{alt:'media',supportsAllDrives:'true'}));
      if(Number(response.headers.get('content-length'))>MAX_BYTES) throw error('image_too_large');
      if(!response.body) throw error('empty_image');
      const chunks = []; let size=0;
      for await(const chunk of response.body) {
        size+=chunk.length;
        if(size>MAX_BYTES) throw error('image_too_large');
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    }
  };
}

function category(name, id) {
  const [fr,en] = clean(name).split('|',2).map(part=>part.trim());
  return {id:digest(id),fr:fr||en||'Photos',en:en||fr||'Photos'};
}

// Only real photos directly under the chosen folder or its immediate
// subfolders are eligible. Shortcuts, documents, nested folders and originals
// outside the publication folder are never downloaded or exposed.
async function collectFiles(drive, root) {
  const info = await drive.folder(root);
  if(info.id!==root || info.mimeType!==FOLDER || info.trashed) throw error('drive_access_denied');
  const direct = (await drive.list(root)).filter(file=>!file.trashed && file.parents?.includes(root) && ID.test(file.id));
  const folders = direct.filter(file=>file.mimeType===FOLDER && !String(file.name||'').startsWith('.'));
  if(folders.length>MAX_FOLDERS) throw error('gallery_limit');
  const rows = new Map();
  let skipped = 0, diagnostics = [];
  function add(files, parent, group) {
    for(const file of files) {
      if(file.trashed || !ID.test(file.id) || !file.parents?.includes(parent)) continue;
      const type=String(file.mimeType||'').toLowerCase(), name=clean(file.name)||'Photo';
      const isImage=IMAGE_TYPES.has(type)||(type==='application/octet-stream'&&IMAGE_EXTENSION.test(name));
      const reject=code=>{skipped++;if(diagnostics.length<60)diagnostics.push({name,album:group,code});};
      if(!isImage){if(type.startsWith('image/'))reject('unsupported_image_type');continue;}
      const size=Number(file.size);
      if(!Number.isFinite(size)||size<=0){reject('missing_file_size');continue;}
      if(size>MAX_BYTES){reject('image_too_large');continue;}
      if(file.capabilities?.canDownload!==true){reject('download_not_allowed');continue;}
      if(!file.md5Checksum&&!file.modifiedTime){reject('missing_file_revision');continue;}
      const id=digest(file.id), revision=digest([file.id,file.md5Checksum||'',file.modifiedTime||'',size]);
      if(!rows.has(id))rows.set(id,{id,revision,sourceId:file.id,name,category:group,at:Date.parse(file.modifiedTime)||0});
    }
  }
  add(direct,root,{id:'general',fr:'Moments Arty',en:'Arty moments'});
  for(const folder of folders) add(await drive.list(folder.id),folder.id,category(folder.name,folder.id));
  if(rows.size>MAX_PHOTOS) throw error('gallery_limit');
  return {items:[...rows.values()].sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id)),skipped,diagnostics};
}

function publicItem(row) {
  const prefix='/api/gallery/image/'+row.id+'/'+row.revision+'/';
  return {id:row.id,category:row.category,width:row.width,height:row.height,thumbnail:prefix+'thumb',image:prefix+'large'};
}

function createGallery({directory, env=process.env, drive:injectedDrive, config:injectedConfig, now=Date.now}={}) {
  let config, configError='';
  try { config=injectedConfig||configuration(env); } catch(e) {configError=e.code||'invalid_configuration';}
  const enabled=Boolean(config), scope=enabled?digest([config.folderId,config.email,config.clientId||'service']):'';
  const oauth=enabled&&config.mode==='oauth'?galleryOAuth.createOAuth(config,path.join(directory,'private')):null;
  const connected=()=>enabled&&(!oauth||oauth.connected());
  const manifestPath=path.join(directory,'manifest.json');
  let manifest={scope,syncedAt:0,items:[],skipped:0,pending:0};
  let running=false, lastError=configError, attemptedAt=0, revoked=false, diagnostics=[], detected=0;
  const retryAfter=new Map();
  const filename=(row,variant)=>path.join(directory,row.id+'-'+row.revision+'-'+variant+'.webp');
  if(enabled) {
    try {
      const cached=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
      if(cached.scope===scope&&Number.isFinite(cached.syncedAt)&&Array.isArray(cached.items))manifest={...cached,items:cached.items.filter(row=>HASH.test(row.id)&&HASH.test(row.revision)&&Number.isFinite(row.width)&&Number.isFinite(row.height)&&row.category&&fs.existsSync(filename(row,'thumb'))&&fs.existsSync(filename(row,'large')))};
    } catch {}
  }
  const drive=enabled?(injectedDrive||createDrive(oauth?{...config,getBearer:oauth.bearer,invalidate:oauth.invalidate}:config)):null;
  const active=()=>connected()&&!revoked&&manifest.syncedAt>0&&now()-manifest.syncedAt<=MAX_STALE;
  function snapshot() {return {items:active()?manifest.items.map(publicItem):[]};}
  function status() {
    return {configured:enabled,connected:connected(),mode:config?.mode||'service',googleEmail:config?.email||'',serviceAccount:oauth?'':config?.email||'',folderId:config?.folderId||'',running,
      lastSync:manifest.syncedAt?new Date(manifest.syncedAt).toISOString():null,
      lastAttempt:attemptedAt?new Date(attemptedAt).toISOString():null,
      error:lastError||null,count:active()?manifest.items.length:0,skipped:manifest.skipped||0,pending:manifest.pending||0,
      intervalMinutes:5,stale:enabled&&!active(),detected,diagnostics};
  }
  function findImage(id,revision,variant) {
    if(!active()||!HASH.test(id)||!HASH.test(revision)||!['thumb','large'].includes(variant))return null;
    const row=manifest.items.find(item=>item.id===id&&item.revision===revision);
    if(!row)return null;
    const target=filename(row,variant);
    return fs.existsSync(target)?target:null;
  }
  async function render(item) {
    const input=await drive.download(item.sourceId);
    // Re-encode both sizes; Sharp does not retain EXIF/GPS or other metadata
    // unless explicitly requested. Do not ever store/serve the original.
    let large,thumb;
    try{
      const source=sharp(input,{limitInputPixels:MAX_PIXELS,sequentialRead:true,failOn:'error'});
      const meta=await source.metadata();
      if(!['jpeg','png','webp','heif','avif'].includes(meta.format))throw error('image_format_unavailable');
      if(meta.width*meta.height>MAX_PIXELS)throw error('image_pixel_limit');
      large=await source.rotate().resize({width:1800,height:1800,fit:'inside',withoutEnlargement:true}).webp({quality:80}).toBuffer({resolveWithObject:true});
      if(large.data.length>3*1024*1024)large=await sharp(large.data).webp({quality:65}).toBuffer({resolveWithObject:true});
      thumb=await sharp(large.data).resize({width:700,height:700,fit:'inside',withoutEnlargement:true}).webp({quality:75}).toBuffer();
      if(thumb.length>768*1024)thumb=await sharp(large.data).resize({width:600,height:600,fit:'inside',withoutEnlargement:true}).webp({quality:58}).toBuffer();
    }catch(e){
      if(['image_format_unavailable','image_pixel_limit'].includes(e.code))throw e;
      const message=String(e.message||'');
      throw error(/pixel limit|too many pixels/i.test(message)?'image_pixel_limit':/unsupported|heif|heic|decoder/i.test(message)?'image_format_unavailable':'image_decode_failed');
    }
    if(large.data.length>3*1024*1024||thumb.length>768*1024)throw error('image_output_too_large');
    const row={id:item.id,revision:item.revision,category:item.category,at:item.at,width:large.info.width,height:large.info.height};
    fs.writeFileSync(filename(row,'large'),large.data);
    fs.writeFileSync(filename(row,'thumb'),thumb);
    return row;
  }
  function publish(next) {
    const tmp=manifestPath+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600});
    fs.renameSync(tmp,manifestPath);
    manifest=next;
    const keep=new Set(next.items.flatMap(row=>['thumb','large'].map(v=>path.basename(filename(row,v)))));
    for(const file of fs.readdirSync(directory)) {
      if(/^[a-f0-9]{32}-[a-f0-9]{32}-(thumb|large)\.webp$/.test(file)&&!keep.has(file)) {
        try{fs.unlinkSync(path.join(directory,file));}catch{}
      }
    }
  }
  async function sync({force=false}={}) {
    if(!connected()||running)return status();
    running=true; attemptedAt=now();
    if(force)retryAfter.clear();
    try{
      fs.mkdirSync(directory,{recursive:true,mode:0o700});
      const scan=await collectFiles(drive,config.folderId);
      diagnostics=scan.diagnostics.slice();detected=scan.items.length+scan.skipped;
      const old=new Map(manifest.items.map(row=>[row.id,row]));
      const retained=[],fresh=[];
      for(const item of scan.items){
        const previous=old.get(item.id);
        if(previous?.revision===item.revision&&fs.existsSync(filename(previous,'thumb'))&&fs.existsSync(filename(previous,'large'))){
          retained.push({...previous,category:item.category,at:item.at});
        }else fresh.push(item);
      }
      // Immediately revoke photos deleted, moved or replaced in Drive, before
      // generating thumbnails for newly added files.
      publish({scope,syncedAt:now(),items:retained,skipped:scan.skipped,pending:fresh.length});
      revoked=false;lastError='';
      let budget=MAX_NEW_PER_SYNC,failed=0;
      const next=retained.slice(), currentIds=new Set(fresh.map(row=>row.revision));
      for(const rev of retryAfter.keys())if(!currentIds.has(rev))retryAfter.delete(rev);
      const recordFailure=(item,code)=>{if(diagnostics.length<60)diagnostics.push({name:item.name,album:item.category,code});};
      for(const item of fresh){
        const previousFailure=retryAfter.get(item.revision);
        if(previousFailure?.until>now()){failed++;recordFailure(item,previousFailure.code);continue;}
        if(!budget)continue;
        budget--;
        try{next.push(await render(item));retryAfter.delete(item.revision);}
        catch(e){
          const code=['image_too_large','empty_image','image_pixel_limit','image_format_unavailable','image_decode_failed','image_output_too_large','drive_access_denied','google_auth_failed','drive_request_failed'].includes(e.code)?e.code:'image_import_failed';
          retryAfter.set(item.revision,{until:now()+(code==='drive_request_failed'?INTERVAL:MAX_STALE),code});failed++;recordFailure(item,code);
          console.warn('Gallery image import:',code);
          if(code==='google_auth_failed')throw e;
        }
      }
      next.sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id));
      publish({scope,syncedAt:now(),items:next,skipped:scan.skipped+failed,pending:Math.max(0,scan.items.length-next.length-failed)});
    }catch(e){
      lastError=['drive_access_denied','google_auth_failed','drive_request_failed','gallery_limit','incomplete_drive_list'].includes(e.code)?e.code:'sync_failed';
      if(lastError==='drive_access_denied'||lastError==='google_auth_failed'){revoked=true;try{if(fs.existsSync(directory))publish({scope,syncedAt:0,items:[],skipped:0,pending:0});}catch{}}
      console.warn('Gallery synchronization:',lastError);
    }finally{running=false;}
    return status();
  }
  function start(listener){
    if(!enabled)return;
    void sync();
    const timer=setInterval(()=>void sync(),INTERVAL);timer.unref();
    listener?.once('close',()=>clearInterval(timer));
  }
  function hide(){revoked=true;lastError='';diagnostics=[];detected=0;retryAfter.clear();if(fs.existsSync(directory))publish({scope,syncedAt:0,items:[],skipped:0,pending:0});}
  return {snapshot,status,findImage,sync,start,hide,oauth,oauthConfig:oauth?config:null};
}
function installGallery(app,{directory,fullAdminOnly,rateLimit,sessionValid,env=process.env}) {
  const gallery=createGallery({directory,env});
  galleryOAuth.installOAuth(app,{config:gallery.oauthConfig,oauth:gallery.oauth,gallery,fullAdminOnly,rateLimit,sessionValid});
  app.get('/api/gallery',(_req,res)=>res.set('Cache-Control','no-store').json(gallery.snapshot()));
  app.get('/api/gallery/image/:id/:revision/:variant',(req,res)=>{
    const target=gallery.findImage(req.params.id,req.params.revision,req.params.variant);
    if(!target)return res.set('Cache-Control','no-store').sendStatus(404);
    return res.set({'Cache-Control':'public, max-age=60, must-revalidate','X-Content-Type-Options':'nosniff'}).type('image/webp').sendFile(target,{cacheControl:false});
  });
  app.get('/api/admin/gallery',fullAdminOnly,(_req,res)=>res.set('Cache-Control','private, no-store').json(gallery.status()));
  app.post('/api/admin/gallery/sync',fullAdminOnly,rateLimit,(req,res)=>{
    if(!gallery.status().connected)return res.status(409).json(gallery.status());
    void gallery.sync({force:true});
    return res.status(202).set('Cache-Control','private, no-store').json(gallery.status());
  });
  app.locals.startGallerySync=listener=>gallery.start(listener);
  return gallery;
}
module.exports={installGallery,createGallery,createDrive,collectFiles,configuration,publicItem};
