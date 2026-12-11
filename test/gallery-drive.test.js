'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),sharp=require('sharp');
const {installGallery,createGallery,collectFiles,publicItem,configuration}=require('../gallery-drive');
const root='root-folder-1',album='album-folder-1',pic='photo-valid-1';
const folder=(id,parent,name='Art Brunch')=>({id,mimeType:'application/vnd.google-apps.folder',parents:[parent],name});
const photo=(id,parent,extra={})=>({id,mimeType:'image/jpeg',parents:[parent],size:'1000',modifiedTime:'2026-12-01T12:00:00Z',md5Checksum:'abc',capabilities:{canDownload:true},...extra});
test('gallery enumerates only explicitly scoped photos and ignores shortcuts and nested folders',async()=>{
 const drive={folder:async()=>({id:root,mimeType:'application/vnd.google-apps.folder'}),list:async id=>id===root?[
  folder(album,root,'Ateliers | Workshops'),photo('direct-photo-1',root),photo('outside-photo-1','unrelated-folder'),photo('shortcut-file',root,{mimeType:'application/vnd.google-apps.shortcut'})
 ]:[photo(pic,album),folder('nested-folder',album),photo('blocked-photo',album,{capabilities:{canDownload:false}})]};
 const scan=await collectFiles(drive,root);
 assert.equal(scan.items.length,2);assert.equal(scan.skipped,1);
 const item=scan.items.find(p=>p.sourceId===pic);assert.equal(item.category.en,'Workshops');
 assert(!JSON.stringify(publicItem({...item,width:10,height:10})).includes(pic));
});
test('cached photos are re-encoded, removed after sync, and hidden on revoked access',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arty-gallery-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const bytes=await sharp({create:{width:40,height:30,channels:3,background:'orange'}}).jpeg().toBuffer();
 let rows=[photo(pic,root)],denied=false,downloads=0;
 const drive={folder:async()=>{if(denied)throw Object.assign(Error(),{code:'drive_access_denied'});return {id:root,mimeType:'application/vnd.google-apps.folder'};},list:async()=>rows,download:async()=>{downloads++;return bytes;}};
 const gallery=createGallery({directory:dir,config:{folderId:root,email:'fixture@example.test'},drive});
 await gallery.sync();assert.equal(downloads,1);
 const image=gallery.snapshot().items[0];assert(image.thumbnail.endsWith('/thumb'));
 const [, , , ,id,revision]=image.thumbnail.split('/');
 assert(gallery.findImage(id,revision,'thumb'));assert.equal(gallery.findImage(id,revision,'../manifest.json'),null);
 await gallery.sync();assert.equal(downloads,1);
 rows=[];await gallery.sync();assert.equal(gallery.snapshot().items.length,0);assert.equal(gallery.findImage(id,revision,'thumb'),null);
 rows=[photo(pic,root)];await gallery.sync();assert.equal(gallery.snapshot().items.length,1);
 denied=true;await gallery.sync();assert.equal(gallery.snapshot().items.length,0);
});
test('unconfigured gallery does not expose cached data',()=>{
 assert.equal(configuration({}),null);
 const gallery=createGallery({directory:os.tmpdir(),env:{}});assert.deepEqual(gallery.snapshot(),{items:[]});
 assert.equal(gallery.status().configured,false);
});

test('server startup can install the gallery and register routes with or without OAuth configuration',()=>{
 const register=env=>{
   const routes=new Map();
   const app={locals:{},get:(url,...handlers)=>routes.set('GET '+url,handlers),post:(url,...handlers)=>routes.set('POST '+url,handlers)};
   const owner=()=>{},limit=()=>{};
   const gallery=installGallery(app,{directory:path.join(os.tmpdir(),'arty-gallery-startup-fixture'),env,fullAdminOnly:owner,rateLimit:limit,sessionValid:()=>true});
   assert.equal(typeof app.locals.startGallerySync,'function');
   assert(routes.has('GET /api/gallery'));
   assert(routes.has('GET /api/gallery/image/:id/:revision/:variant'));
   assert.equal(routes.get('GET /api/admin/gallery')[0],owner);
   assert.equal(routes.get('POST /api/admin/gallery/sync')[0],owner);
   return {gallery,routes,owner};
 };
 const off=register({});
 assert.equal(off.gallery.status().configured,false);
 const on=register({ARTY_GALLERY_FOLDER_ID:root,ARTY_GALLERY_CLIENT_ID:'fixture.apps.googleusercontent.com',ARTY_GALLERY_CLIENT_SECRET:'fixture-secret',ARTY_GALLERY_GOOGLE_EMAIL:'gallery@example.test'});
 assert.equal(on.gallery.status().configured,true);
 assert.equal(on.gallery.status().mode,'oauth');
 assert.equal(on.routes.get('POST /api/admin/gallery/oauth/start')[0],on.owner);
 assert(on.routes.has('GET /api/admin/gallery/oauth/callback'));
});

test('manual synchronization retries a failed photo without waiting for backoff',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arty-gallery-retry-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const bytes=await sharp({create:{width:40,height:30,channels:3,background:'orange'}}).jpeg().toBuffer();
 let fail=true,downloads=0;
 const drive={folder:async()=>({id:root,mimeType:'application/vnd.google-apps.folder'}),list:async()=>[photo(pic,root,{name:'test.jpg'})],download:async()=>{downloads++;if(fail)throw Object.assign(Error(),{code:'drive_request_failed'});return bytes;}};
 const gallery=createGallery({directory:dir,config:{folderId:root,email:'fixture@example.test'},drive,now:()=>1700000000000});
 await gallery.sync();
 assert.equal(gallery.status().skipped,1);
 assert.equal(gallery.status().diagnostics[0].code,'drive_request_failed');
 assert.equal(gallery.status().diagnostics[0].name,'test.jpg');
 assert.equal(gallery.status().pending,0);
 assert.equal(gallery.snapshot().items.length,0);
 fail=false;await gallery.sync();assert.equal(downloads,1);
 await gallery.sync({force:true});assert.equal(downloads,2);
 assert.equal(gallery.status().count,1);assert.equal(gallery.status().skipped,0);
 assert.equal(gallery.status().diagnostics.length,0);
 assert(!JSON.stringify(gallery.snapshot()).includes('test.jpg'));
});
test('eligible image metadata reports rejected formats and accepts common JPEG aliases',async()=>{
 const drive={folder:async()=>({id:root,mimeType:'application/vnd.google-apps.folder'}),list:async()=>[
 photo(pic,root,{name:'pixel.jpg',mimeType:'image/pjpeg'}),
 photo('octet-photo-1',root,{name:'test.JPG',mimeType:'application/octet-stream'}),
 photo('large-photo-1',root,{name:'large.jpg',size:String(31*1024*1024)}),
 photo('unsupported-photo',root,{name:'raw.tiff',mimeType:'image/tiff'})]};
 const result=await collectFiles(drive,root);
 assert.equal(result.items.length,2);assert.equal(result.skipped,2);
 assert.deepEqual(result.diagnostics.map(row=>row.code),['image_too_large','unsupported_image_type']);
});
