'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),sharp=require('sharp');
const {createGallery,collectFiles,publicItem,configuration}=require('../gallery-drive');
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
