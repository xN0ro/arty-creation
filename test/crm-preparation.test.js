'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {configuration,checksums,backupWebsite}=require('../scripts/crm-prepare-production.cjs');

const fixture={
 ARTY_CRM_PREPARE_DATABASE:'1',ARTY_CRM_BACKUP_CONFIRMED:'1',RENDER:'true',
 RENDER_GIT_BRANCH:'main',RENDER_SERVICE_ID:'srv-d6mssecr85hc73db95f0',
 ARTY_CRM_ENABLED:'0',ARTY_CRM_QUOTE_PAYMENTS:'0',ARTY_CRM_LIVE_PAYMENTS_APPROVED:'0',
 ARTY_CRM_AUTOMATION_ENABLED:'0',ARTY_DATA_DIR:'/var/data',
 ARTY_CRM_SALES_DATABASE_NAME:'arty_crm_production_db',
 ARTY_CRM_SALES_DATABASE_URL:'postgresql://fixture:fixture@dpg-dcdgifs0916s739fa6v0-a/arty_crm_production_db',
};
test('preparation is restricted to the approved service, branch, internal database, disk and dormant flags',()=>{
 const config=configuration(fixture);
 assert.equal(config.name,'arty_crm_production_db');
 assert.equal(config.dbPath,'/var/data/db.json');
 for(const changes of [
  {ARTY_CRM_PREPARE_DATABASE:'0'},{ARTY_CRM_BACKUP_CONFIRMED:'0'},{RENDER:'false'},
  {RENDER_GIT_BRANCH:'feature/arty-crm-standalone'},{RENDER_SERVICE_ID:'fixture-other-service'},
  {ARTY_CRM_ENABLED:'1'},{ARTY_CRM_QUOTE_PAYMENTS:'1'},{ARTY_CRM_LIVE_PAYMENTS_APPROVED:'1'},
  {ARTY_CRM_AUTOMATION_ENABLED:'1'},{ARTY_CRM_SALES_DATABASE_NAME:'arty_crm_staging'},
  {ARTY_CRM_SALES_DATABASE_URL:'postgresql://fixture:fixture@unrelated/arty_crm_production_db'},
  {ARTY_DATA_DIR:'/var/data/other'},{ARTY_DB_PATH:'/tmp/db.json'},
 ])assert.throws(()=>configuration({...fixture,...changes}));
 assert.equal(checksums().length,11);
 assert(checksums().every(row=>/^[a-f0-9]{64}$/.test(row.checksum)));
});
test('backup verifies a complete copy and preserves JSON, uploads, and sidecar files',async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'arty-backup-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'uploads'));
 fs.writeFileSync(path.join(root,'db.json'),JSON.stringify({users:[{id:1}],orders:[{id:'fixture'}]}));
 fs.writeFileSync(path.join(root,'uploads','fixture.bin'),Buffer.from([0,1,2,3,255]));
 fs.writeFileSync(path.join(root,'db.json.post-event-reviews.json'),'{"reviews":[]}');
 const keys=['db.json','uploads/fixture.bin','db.json.post-event-reviews.json'];
 const originals=Object.fromEntries(keys.map(key=>[key,fs.readFileSync(path.join(root,key))]));
 assert.equal((await backupWebsite(root,path.join(root,'db.json'))).files,3);
 const parent=path.join(root,'.crm-release-backups');
 const [name]=fs.readdirSync(parent),dest=path.join(parent,name);
 const manifest=JSON.parse(fs.readFileSync(path.join(dest,'release-manifest.json'),'utf8'));
 assert.equal(manifest.files.length,3);
 for(const key of keys){
   const original=originals[key];
   assert.deepEqual(fs.readFileSync(path.join(dest,key)),original);
   assert.deepEqual(fs.readFileSync(path.join(root,key)),original);
   assert.equal(manifest.files.find(row=>row.file===key).sha256,createHash('sha256').update(original).digest('hex'));
   assert.equal(fs.statSync(path.join(dest,key)).mode&0o777,0o600);
 }
 assert.equal(fs.statSync(parent).mode&0o777,0o700);
 assert.equal((await backupWebsite(root,path.join(root,'db.json'))).files,3);
 assert.equal(fs.readdirSync(parent).length,2);
});
test('invalid website JSON or a symbolic link fails before copying',async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'arty-backup-invalid-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const db=path.join(root,'db.json');
 fs.writeFileSync(db,'invalid-json');
 await assert.rejects(backupWebsite(root,db));
 assert.equal(fs.existsSync(path.join(root,'.crm-release-backups')),false);
 fs.writeFileSync(db,'{}');
 fs.symlinkSync(db,path.join(root,'unsafe-link'));
 await assert.rejects(backupWebsite(root,db),/Unexpected special file/);
 assert.equal(fs.existsSync(path.join(root,'.crm-release-backups')),false);
});
