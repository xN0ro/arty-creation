'use strict';

const cleanHtml=require('sanitize-html');
const MailComposer=require('nodemailer/lib/mail-composer');
const f=require('./crm-sales-fields');
const signatures=require('./crm-email-signature');
const { record }=require('./crm-sales');

const addresses=/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,24}/gi;
const exact=/^[a-z0-9][a-z0-9._%+'-]{0,63}@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,24}$/i;
const providerId=/^[A-Za-z0-9_-]{1,200}$/;
const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);

function mailbox(value) {
  const email=f.text(value,240).toLowerCase();
  if (!exact.test(email)) f.invalid();
  return email;
}

function readAddresses(value) {
  return [...new Set((String(value||'').slice(0,12000).match(addresses)||[])
    .map(email=>email.toLowerCase()).filter(email=>exact.test(email)))].slice(0,30);
}

function header(value,max=240) {
  return String(value||'').replace(/[\u0000-\u001f\u007f]+/g,' ').slice(0,max).trim();
}

function messageId(value) {
  return /^<[A-Za-z0-9._+%=-]{1,200}@[A-Za-z0-9.-]{1,200}>$/.test(value||'')?value:'';
}

function rich(value) {
  return cleanHtml(f.text(value,48000),{
    allowedTags:['p','div','br','b','strong','em','i','u','ul','ol','li','blockquote','a'],
    allowedAttributes:{a:['href']},allowedSchemes:['https','mailto'],allowProtocolRelative:false,
  });
}

function plain(value) {
  return cleanHtml(String(value||'').slice(0,90000).replace(/<\/(?:p|div|li|blockquote)>|<br\s*\/?>/gi,'\n'),{
    allowedTags:[],allowedAttributes:{},
  }).replace(/&(amp|lt|gt|quot|#39|nbsp);/g,(_,char)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'",nbsp:' '})[char])
    .replace(/\u0000/g,'').replace(/\n{3,}/g,'\n\n').trim().slice(0,18000);
}

function mailing(value) {
  if (!Array.isArray(value)||value.length>12) f.invalid();
  return [...new Set(value.map(mailbox))];
}

function safeDraft(input) {
  f.object(input);
  const mode=f.text(input.mode||'new',20);
  if(!['new','reply','reply_all','forward'].includes(mode))f.invalid();
  const anchor=mode==='new'?'':f.text(input.anchor||'',200);
  if(mode!=='new'&&!providerId.test(anchor))f.invalid();
  const values={mode,anchor,to:mailing(input.to||[]),cc:mailing(input.cc||[]),bcc:mailing(input.bcc||[]),
    subject:f.text(input.subject||'',180),html:rich(input.html||''),signatureLanguage:input.signatureLanguage||'en'};
  if(!['en','fr'].includes(values.signatureLanguage))f.invalid();
  if(/[\r\n\u0000]/.test(values.subject)||new Set([...values.to,...values.cc,...values.bcc]).size>12) f.invalid();
  const attachments=input.attachments||[];
  if (!Array.isArray(attachments)||attachments.length>6) f.invalid();
  values.attachments=[...new Set(attachments.map(f.uuid))];
  return values;
}

async function salesContact(client,person,opportunityId,trackContact=false) {
  const ctx={scope:person.scope};
  const opportunity=await record(client,ctx,opportunityId,true);
  if(trackContact&&opportunity.kind==='contact'){
    const context=await directContact(client,person,opportunityId);
    return {...context,opportunity,direct:true};
  }
  if (opportunity.kind!=='opportunity'||!opportunity.contact_id) {
    f.conflict('Link a contact with a professional email to this opportunity first.', 'Liez d’abord un contact avec un courriel professionnel à cette opportunité.');
  }
  const contact=await record(client,ctx,opportunity.contact_id,true);
  if(contact.kind!=='contact'||!exact.test(contact.details.email||'')) {
    f.conflict('The linked contact needs a valid email.', 'Le contact associé doit avoir un courriel valide.');
  }
  return {opportunity,contact,email:contact.details.email};
}

async function directContact(client,person,id){
  const contact=await record(client,{scope:person.scope},id,true);
  if(contact.kind!=='contact'||!exact.test(contact.details.email||'')){
    f.conflict('This contact needs a valid email.','Ce contact doit avoir un courriel valide.');
  }
  return {opportunity:null,contact,email:contact.details.email};
}

async function files(client,opportunityId,ids,download=false) {
  if(!ids.length)return [];
  const columns=download?'id,name,content_type,contents,octet_length(contents) AS size':'id,name,content_type,octet_length(contents) AS size';
  const {rows}=await client.query(`SELECT ${columns} FROM arty_crm.sales_attachment WHERE record_id=$1 AND id=ANY($2::uuid[])`,[opportunityId,ids]);
  if(rows.length!==ids.length)f.missing();
  if(rows.reduce((total,row)=>total+row.size,0)>5*1024*1024)f.invalid();
  return rows;
}

async function mime(draft,connection,files) {
  const content=draft.content;
  const signature=signatures.render({...connection.person,email:connection.row.email},content.signature||connection.person.signature,content.signatureLanguage||'en');
  const message=new MailComposer({
    from:{name:header(connection.person.name,140),address:connection.row.email},
    to:content.to,cc:content.cc,bcc:content.bcc,
    subject:content.subject,html:content.html+signature.html,text:plain(content.html)+(signature.text?'\n\n'+signature.text:''),
    messageId:draft.rfc_message_id,inReplyTo:content.inReplyTo||undefined,references:content.inReplyTo?[content.references,content.inReplyTo].filter(Boolean):undefined,
    attachments:[...files.map(file=>({filename:file.name,contentType:file.content_type,content:file.contents})),...signature.attachments],
    disableFileAccess:true,disableUrlAccess:true,
  }).compile();
  message.keepBcc=true;
  return (await message.build()).toString('base64url');
}

function metadata(item) {
  const entries=(item.payload?.headers||[]).slice(0,50).map(({name,value})=>[header(name,80).toLowerCase(),header(value,2800)]);
  const fields=new Map(entries), utc=Number(item.internalDate), stamp=new Date(utc);
  if (!providerId.test(item.id||'')||!Number.isFinite(+stamp)||utc<=0) return null;
  return {
    id:item.id,date:stamp,labels:item.labelIds||[],
    headers:{from:readAddresses(fields.get('from')),to:readAddresses(fields.get('to')),cc:readAddresses(fields.get('cc')),
      subject:header(fields.get('subject'),240), messageId:messageId(fields.get('message-id')),
      references:String(fields.get('references')||'').split(/\s+/).map(messageId).filter(Boolean).slice(-10)},
  };
}

function preview(item) {
  const texts={}, names=[];
  function walk(part,depth=0) {
    if(!part||depth>10) return;
    if(part.filename) {
      if(names.length<15)names.push({name:header(part.filename,160),type:header(part.mimeType,120)});
      return;
    }
    if(['text/plain','text/html'].includes(part.mimeType)&&!texts[part.mimeType]&&typeof part.body?.data==='string'){
      texts[part.mimeType]=Buffer.from(part.body.data.slice(0,120000),'base64url').toString('utf8');
    }
    for(const child of (part.parts||[]).slice(0,30))walk(child,depth+1);
  }
  walk(item.payload);
  return {snippet:texts['text/plain'] ? texts['text/plain'].replace(/\u0000/g,'').slice(0,18000) : plain(texts['text/html']||item.snippet), attachments:names};
}

// Presentation only: keep the complete stored preview for forwarding and history.
function splitQuoted(value) {
  const original=String(value??'').replace(/\r\n?/g,'\n');
  const patterns=[
    /^(?:On|Le) [^\n]{0,300}(?:\n[^\n]{0,180}){0,2}?(?:wrote|a écrit)[ \t]*:[ \t]*$/gim,
    /^(?:_{5,}|-{5,}[ \t]*(?:Original Message|Message d'origine|Message original)[ \t]*-{5,})[ \t]*\n(?:[ \t]*\n){0,2}(?:From|De)[ \t]*:/gim,
    /^(?:From|De)[ \t]*:[^\n]+\n(?:[ \t]*\n){0,2}(?:Sent|Envoyé|Date)[ \t]*:/gim,
    /^(?:[ \t]*>[^\n]*\n){2}/gm,
  ];
  let index=original.length;
  for(const pattern of patterns)for(const match of original.matchAll(pattern)){
    if(match.index>0&&original.slice(0,match.index).trim())index=Math.min(index,match.index);
  }
  return {body:original.slice(0,index).trim(),quotedText:original.slice(index).trim()};
}

module.exports={ splitQuoted,mailbox,readAddresses,header,messageId,providerId,escape,rich,plain,mailing,safeDraft,salesContact,directContact,files,mime,metadata,preview };
