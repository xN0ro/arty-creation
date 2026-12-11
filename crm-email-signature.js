'use strict';
const f=require('./crm-sales-fields');
const fs=require('node:fs');
const path=require('node:path');
const escape=value=>String(value||'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const website='https://creationarty.com', instagram='https://www.instagram.com/creation.arty/', logoId='arty-brand-logo@creationarty.com';
const defaults={enabled:true,titleEn:'',titleFr:'',phone:'',showEmail:true,showInstagram:false,showLogo:true};
function normalize(input={}){
 return Object.fromEntries(Object.keys(defaults).map(key=>[key,typeof defaults[key]==='boolean'?(typeof input?.[key]==='boolean'?input[key]:defaults[key]):typeof input?.[key]==='string'?input[key].replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,key==='phone'?60:100):defaults[key]]));
}
function validate(input){
 f.object(input);
 for(const [key,value] of Object.entries(input)){
  if(!Object.hasOwn(defaults,key)||typeof value!==typeof defaults[key])f.invalid();
  if(typeof value==='string'&&(value.length>(key==='phone'?60:100)||/[\u0000-\u001f\u007f]/.test(value)))f.invalid();
 }
 const out=normalize(input);
 if(out.phone&&!/^[0-9()+. xX#-]{5,60}$/.test(out.phone))f.invalid();
 return out;
}
function view(person,preferences=person.signature){
 return {name:String(person.name||person.email||'').slice(0,140),email:String(person.email||''),...normalize(preferences),website,instagram};
}
let logo;
function render(person,prefs,language='en'){
 const s=view(person,prefs);
 if(!s.enabled)return {html:'',text:'',attachments:[]};
 const title=language==='fr'?s.titleFr:s.titleEn;
 const lines=[s.name,title,'Arty Création',s.phone,s.showEmail?s.email:'','creationarty.com',s.showInstagram?'@creation.arty':''].filter(Boolean);
 let picture='',attachments=[];
 if(s.showLogo){
  try{
   logo||=fs.readFileSync(path.join(__dirname,'public','logoarty.png'));
   picture='<td style="padding:4px 16px 4px 0;vertical-align:middle;"><img src="cid:'+logoId+'" width="96" alt="Arty Création" style="display:block;width:96px;height:auto;max-width:96px;border:0;"></td>';
   attachments=[{filename:'arty-logo.png',contentType:'image/png',content:logo,cid:logoId,contentDisposition:'inline'}];
  }catch{/* The signature stays readable without its logo. */}
 }
 const linkStyle='color:#137c88;text-decoration:none;';
 const rows=['<strong style="font-size:15px;color:#137c88;">'+escape(s.name)+'</strong>',title?escape(title):'','<strong>Arty Création</strong>',
  s.phone?escape(s.phone):'',s.showEmail&&s.email?'<a style="'+linkStyle+'" href="mailto:'+escape(s.email)+'">'+escape(s.email)+'</a>':'',
  '<a style="'+linkStyle+'" href="'+website+'">creationarty.com</a>',s.showInstagram?'<a style="'+linkStyle+'" href="'+instagram+'">@creation.arty</a>':''].filter(Boolean);
 return {html:'<br><table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:14px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.55;color:#35434a;"><tr>'+picture+
  '<td style="border-left:3px solid #168b9c;padding:4px 0 4px 13px;vertical-align:middle;">'+rows.join('<br>')+
  '</td></tr><tr><td colspan="'+(picture?2:1)+'" style="padding-top:10px;border-bottom:2px solid #e98136;"></td></tr></table>',text:lines.join('\n'),attachments};
}
module.exports={normalize,validate,view,render};
