'use strict';

// This is an explicitly opted-in, dormant production preparation, not a
// website-data import. Never run it against staging or another application's DB.
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {createPool,migrate}=require('../db/postgres');
const migrationDirectory=path.join(__dirname,'../db/migrations');
const backupDirectory='.crm-release-backups';
const expectedName='arty_crm_production_db';
const expectedHost='dpg-dcdgifs0916s739fa6v0-a';
const expectedService='srv-d6mssecr85hc73db95f0';

function configuration(env=process.env){
 if(env.ARTY_CRM_PREPARE_DATABASE!=='1'||env.RENDER!=='true'||
    env.RENDER_GIT_BRANCH!=='main'||env.RENDER_SERVICE_ID!==expectedService)
   throw Error('Production preparation requires the approved main Render service.');
 if(env.ARTY_CRM_BACKUP_CONFIRMED!=='1')
   throw Error('Confirm a protected independent website backup before preparation.');
 if(env.ARTY_CRM_ENABLED!=='0'||env.ARTY_CRM_QUOTE_PAYMENTS!=='0'||
    env.ARTY_CRM_LIVE_PAYMENTS_APPROVED!=='0'||env.ARTY_CRM_AUTOMATION_ENABLED!=='0')
   throw Error('Keep CRM, live payments and automation disabled during preparation.');
 let url;try{url=new URL(env.ARTY_CRM_SALES_DATABASE_URL||'');}catch{throw Error('Invalid internal database configuration.');}
 if(env.ARTY_CRM_SALES_DATABASE_NAME!==expectedName||
    url.protocol!=='postgresql:'||url.hostname!==expectedHost||url.pathname!=='/'+expectedName||
    !url.username||!url.password||url.search||url.hash)
   throw Error('The connection must point to the approved private CRM production database.');
 const dataDir=path.resolve(env.ARTY_DATA_DIR||'/var/data');
 const dbPath=path.resolve(env.ARTY_DB_PATH||path.join(dataDir,'db.json'));
 if(dataDir!=='/var/data'||dbPath!==path.join(dataDir,'db.json'))
   throw Error('Unexpected production website disk or database path. Review before proceeding.');
 return {url:url.href,name:expectedName,dataDir,dbPath};
}
function checksums(){
 return fs.readdirSync(migrationDirectory).filter(name=>/^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort().map(name=>({
  name,checksum:createHash('sha256').update(fs.readFileSync(path.join(migrationDirectory,name),'utf8').replace(/\r\n/g,'\n')).digest('hex')
 }));
}
async function verifySchema(pool,name){
 const {rows:[target]}=await pool.query('SELECT current_database() AS name');
 if(target?.name!==name)throw Error('Unexpected connected database.');
 const expected=checksums();
 const {rows:actual}=await pool.query('SELECT name,checksum FROM arty_crm.schema_migration ORDER BY name');
 if(actual.length!==expected.length||expected.some((row,i)=>row.name!==actual[i]?.name||row.checksum!==actual[i]?.checksum))
   throw Error('CRM migration history does not match the reviewed release.');
 const {rows:[state]}=await pool.query("SELECT to_regclass('arty_crm.sales_record') IS NOT NULL AS sales, to_regclass('arty_crm.sales_quote_version') IS NOT NULL AS quotes, to_regclass('arty_crm.phone_conversation') IS NOT NULL AS communications");
 if(!state.sales||!state.quotes||!state.communications)throw Error('Expected CRM relations are missing.');
 return expected.length;
}
async function prepareDatabase(pool,name){
 const {rows:[target]}=await pool.query("SELECT current_database() AS name, EXISTS(SELECT 1 FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema','arty_crm') AND schemaname NOT LIKE 'pg_toast%') AS unrelated");
 if(target?.name!==name||target.unrelated)throw Error('Unexpected or unrelated database. No migrations applied.');
 const added=await migrate(pool);
 const count=await verifySchema(pool,name);
 return {applied:added.length,verified:count};
}
async function digest(file){
 const h=createHash('sha256');
 for await(const chunk of fs.createReadStream(file))h.update(chunk);
 return h.digest('hex');
}
function inventory(root,relative=''){
 const directory=path.join(root,relative),list=[];
 for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
   if(!relative&&entry.name===backupDirectory)continue;
   const key=path.join(relative,entry.name);
   if(entry.isDirectory())list.push(...inventory(root,key));
   else if(entry.isFile())list.push({key,size:fs.statSync(path.join(root,key)).size});
   else throw Error('Unexpected special file on the website disk. Review backup manually.');
 }
 return list;
}
async function backupWebsite(dataDir,dbPath){
 // Only called before core-server starts, on the persistent-disk service.
 // This local recovery copy does not replace an independent off-disk backup.
 const original=JSON.parse(fs.readFileSync(dbPath,'utf8'));
 if(!original||typeof original!=='object'||Array.isArray(original))throw Error('The existing website database is invalid.');
 if(fs.realpathSync(dataDir)!==dataDir)throw Error('Unexpected symbolic link on the website disk.');
 const files=inventory(dataDir);
 if(!files.some(row=>row.key===path.relative(dataDir,dbPath)))throw Error('Website database missing from backup inventory.');
 const bytes=files.reduce((n,row)=>n+row.size,0);
 const stat=fs.statfsSync(dataDir,{bigint:true});
 if(stat.bavail*stat.bsize<BigInt(bytes+32*1024*1024))
   throw Error('Insufficient space for a protected recovery copy. Take an independent backup and review disk capacity.');
 const root=path.join(dataDir,backupDirectory);
 if(fs.existsSync(root)&&(!fs.lstatSync(root).isDirectory()||fs.lstatSync(root).isSymbolicLink()))
   throw Error('Unexpected backup directory.');
 fs.mkdirSync(root,{mode:0o700,recursive:true});fs.chmodSync(root,0o700);
 const destination=path.join(root,new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID());
 fs.mkdirSync(destination,{mode:0o700});
 try{
  const manifest=[];
  for(const row of files){
   const source=path.join(dataDir,row.key),target=path.join(destination,row.key);
   fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
   fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);fs.chmodSync(target,0o600);
   const checksum=await digest(target);
   if(checksum!==await digest(source)||fs.statSync(target).size!==row.size)throw Error('Website backup verification failed.');
   manifest.push({file:row.key,bytes:row.size,sha256:checksum});
  }
  JSON.parse(fs.readFileSync(path.join(destination,path.relative(dataDir,dbPath)),'utf8'));
  fs.writeFileSync(path.join(destination,'release-manifest.json'),JSON.stringify({createdAt:new Date().toISOString(),commit:process.env.RENDER_GIT_COMMIT||'',files:manifest},null,2),{mode:0o600,flag:'wx',flush:true});
  return {files:manifest.length,bytes};
 }catch(error){fs.rmSync(destination,{recursive:true,force:true});throw error;}
}
async function prepare(env=process.env){
 const cfg=configuration(env);
 const pool=createPool(cfg.url);
 try{
  // Check connectivity and identity before copying the website's disk.
  const {rows:[target]}=await pool.query('SELECT current_database() AS name');
  if(target?.name!==cfg.name)throw Error('Unexpected connected database.');
  const backup=await backupWebsite(cfg.dataDir,cfg.dbPath);
  const migration=await prepareDatabase(pool,cfg.name);
  console.log('CRM production preparation verified: '+migration.verified+' migrations, '+migration.applied+' newly applied; '+backup.files+' website files copied and verified. CRM remains disabled.');
  return {backup,migration};
 }finally{await pool.end();}
}
if(require.main===module)prepare().catch(error=>{
 // Do not print provider errors or connection strings.
 console.error('CRM production preparation failed:',error.code||error.name);
 process.exitCode=1;
});
module.exports={configuration,checksums,verifySchema,prepareDatabase,backupWebsite,prepare};