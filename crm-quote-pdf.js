'use strict';

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { join } = require('node:path');
const sharp = require('sharp');

const ink=rgb(.11,.19,.18), muted=rgb(.29,.37,.36), orange=rgb(.81,.25,.12);
const cream=rgb(.98,.965,.94), pale=rgb(.90,.94,.91), white=rgb(1,1,1);
const width=612, height=792, left=46, right=566, floor=65;
let logoBytes;

function encoding(font,value) {
  return [...String(value||'').replace(/[\t\r]/g,' ')].map(char=>{
    try { font.encodeText(char); return char; }
    catch {
      const reduced=char.normalize('NFKD').replace(/\p{M}/gu,'');
      try { font.encodeText(reduced); return reduced; } catch { return '?'; }
    }
  }).join('');
}

function wrap(font,value,size,space) {
  const text=encoding(font,value.replace(/\n/g,' '));
  const result=[];
  let line='';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const combination=line?line+' '+word:word;
    if (font.widthOfTextAtSize(combination,size)<=space) { line=combination; continue; }
    if (line) result.push(line);
    line='';
    for (const letter of word) {
      if (line && font.widthOfTextAtSize(line+letter,size)>space) { result.push(line); line=''; }
      line+=letter;
    }
  }
  if (line) result.push(line);
  return result;
}

async function renderQuote(document, revision, id) {
  const pdf=await PDFDocument.create();
  logoBytes ||= sharp(join(__dirname,'public','logoarty.png')).resize({width:180}).png().toBuffer();
  const logo=await pdf.embedPng(await logoBytes);
  const fonts={
    normal:await pdf.embedFont(StandardFonts.Helvetica),
    bold:await pdf.embedFont(StandardFonts.HelveticaBold),
  };
  const fr=document.language==='fr';
  const word=(en,french)=>fr?french:en;
  const amount=cents=>new Intl.NumberFormat(fr?'fr-CA':'en-CA',{ style:'currency',currency:'CAD' }).format(cents/100)
    .replace(/\u202f|\u00a0/g,' ');
  const reference='ARTY-'+String(id).split('-')[0].toUpperCase();
  pdf.setTitle(document.title);
  pdf.setAuthor('Arty Création');
  pdf.setSubject(word('Commercial quotation','Devis commercial'));
  let page,y;
  const pages=[];

  function text(value,x,y,size=10,font=fonts.normal,color=ink) {
    page.drawText(encoding(font,value),{ x,y,size,font,color });
  }
  function align(value,x,y,size=10,font=fonts.normal,color=ink) {
    const clean=encoding(font,value);
    text(clean,x-font.widthOfTextAtSize(clean,size),y,size,font,color);
  }
  function newPage(first=false) {
    page=pdf.addPage([width,height]);
    pages.push(page);
    page.drawRectangle({x:0,y:height-8,width,height:8,color:orange});
    page.drawImage(logo,{ x:left,y:726,...logo.scaleToFit(52,35) });
    text('ARTY CRÉATION',left+65,742,12,fonts.bold,ink);
    align(word('QUOTATION','DEVIS'),right,744,12,fonts.bold,orange);
    align(reference+'  ·  v'+revision,right,727,10,fonts.normal,muted);
    page.drawLine({start:{x:left,y:714},end:{x:right,y:714},thickness:.8,color:pale});
    y=first?691:688;
  }
  function room(points) { if (y-points<floor) newPage(); }
  function paragraph(value,size=10,font=fonts.normal,color=ink) {
    for (const section of String(value||'').split('\n')) {
      for (const line of wrap(font,section,size,right-left)) {
        room(size+5);
        text(line,left,y,size,font,color);
        y-=size+5;
      }
    }
  }
  function tableHeading() {
    room(36);
    page.drawRectangle({x:left,y:y-10,width:right-left,height:26,color:pale});
    text(word('Item or service','Article ou service'),left+10,y,9,fonts.bold);
    align(word('Qty','Qté'),368,y,9,fonts.bold);
    align(word('Unit','Unité'),456,y,9,fonts.bold);
    align(word('Amount','Montant'),right-10,y,9,fonts.bold);
    y-=30;
  }
  function item(line) {
    const title=wrap(fonts.bold,line.name,10,286);
    const details=wrap(fonts.normal,line.description,9,286);
    const estimate=title.length*13+details.length*12+17;
    if (y-estimate<floor) { newPage(); tableHeading(); }
    align(String(line.quantity),368,y,10);
    align(amount(line.unitCents),456,y,10);
    align(amount(line.lineCents),right-10,y,10,fonts.bold);
    for (const value of title) { text(value,left+10,y,10,fonts.bold); y-=13; }
    for (const value of details) { text(value,left+10,y,9,fonts.normal,muted); y-=12; }
    page.drawLine({start:{x:left,y:y+2},end:{x:right,y:y+2},thickness:.65,color:pale});
    y-=14;
  }
  function totalLine(label,cents,highlight=false) {
    if (highlight) page.drawRectangle({x:285,y:y-10,width:right-285,height:25,color:cream});
    text(label,296,y,highlight?12:10,highlight?fonts.bold:fonts.normal);
    align(amount(cents),right-10,y,highlight?12:10,fonts.bold,highlight?orange:ink);
    y-=highlight?28:18;
  }

  newPage(true);
  paragraph(document.title,24,fonts.bold);
  y-=4;
  paragraph(word('Prepared for ','Préparé pour ')+document.recipient,12,fonts.normal,muted);
  paragraph(word('Valid through ','Valide jusqu’au ')+document.expiresOn,10,fonts.normal,muted);
  if (document.description) { y-=10; paragraph(document.description); }
  y-=12;
  tableHeading();
  for (const line of document.lines) item(line);
  const translations={ GST:'TPS', QST:'TVQ', PST:'TVP', HST:'TVH', RST:'TVD' };
  room(107+document.taxLines.length*18);
  y-=5;
  totalLine(word('Subtotal','Sous-total'),document.subtotalCents);
  if (document.discountCents) totalLine(word('Discount','Rabais'),-document.discountCents);
  totalLine(word('Shipping','Livraison'),document.shippingCents);
  for (const line of document.taxLines) {
    const rate=String(line.rate).replace('.',fr?',':'.');
    totalLine((fr?translations[line.code]||line.code:line.code)+' · '+rate+' %',line.amountCents);
  }
  totalLine('Total CAD',document.totalCents,true);
  for (const [index,p] of pages.entries()) {
    page=p;
    page.drawLine({start:{x:left,y:46},end:{x:right,y:46},thickness:.8,color:pale});
    text('ARTY CRÉATION · creationarty.com',left,29,8,fonts.bold,muted);
    align(String(index+1)+' / '+pages.length,right,29,8,fonts.normal,muted);
  }
  return Buffer.from(await pdf.save());
}

module.exports = { renderQuote };
