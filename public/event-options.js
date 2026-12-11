/* Fixed corporate and private experiences. Public tickets are separate. */
let eventOptions=[],eventOptionsError=false;
const offerT=(fr,en)=>I18n.language()==='en'?en:fr;
async function loadEventOptions(){
 try{const r=await artyFetch('/api/event-options',{cache:'no-store'});if(!r.ok)throw Error('Unavailable');const data=await r.json();if(!Array.isArray(data))throw Error('Invalid catalog');eventOptions=data;eventOptionsError=false;}
 catch{eventOptions=[];eventOptionsError=true;}
}
const offerIcons={
 canvas:'<path d="M8 7l4-5 4 5M7 21l2-5m8 5-2-5M5 7h14l-1 9H6z"/><circle cx="12" cy="10" r="1.5"/><path d="M12 12v2m-3-4 3 2 3-2"/>',
 collaborative:'<path d="m8 21 1-4m7 4-1-4M11 4l1-2 1 2M3 4h18l-1 13H4zM5 14l5-5 4 4 3-3 3 4"/><circle cx="16" cy="8" r="1.4"/>',
 wood:'<circle cx="12" cy="12" r="9"/><path d="M7.5 12a4.5 4.5 0 1 1 4.5 4.5 3 3 0 1 1 3-3 1.5 1.5 0 0 1-1.5 1.5M5 5l2 2M18 18l2 2"/>',
 fabric:'<path d="M5 8h14l1 13H4L5 8zM8 9V6a4 4 0 0 1 8 0v3M12 12v6m-3-4 3 2 3-2"/>',
 flowers:'<path d="M4 13h16l-2 8H6zM12 13V5m0 4L7 6m5 4 5-4M7 6V4m10 2V4"/><circle cx="12" cy="3" r="1.5"/><circle cx="6" cy="4" r="1.5"/><circle cx="18" cy="4" r="1.5"/>',
 delivery:'<path d="M2 5h12v12H2zM14 9h4l4 4v4h-8"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>',
 setup:'<path d="M3 10h18v5H3zM5 15v6m14-6v6M7 10V6m5 4V3m5 7V5"/>',
 pickup:'<path d="M4 8l8-5 8 5v11l-8 3-8-3zM4 8l8 5 8-5M12 13v9M9 5l8 5"/>',
 check:'<path d="m5 12 4 4L19 6"/>'
};
function offerIcon(key){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(offerIcons[key]||offerIcons.canvas)+'</svg>';}
function offerPrice(n){return new Intl.NumberFormat(offerT('fr-CA','en-CA'),{style:'currency',currency:'CAD',currencyDisplay:'narrowSymbol',minimumFractionDigits:0,maximumFractionDigits:0}).format(n);}
function offerTitle(o){return offerT(o.title,o.translations?.en?.title||o.title);}
function renderEventOfferIntro(){
 const intro=document.getElementById('eventOfferIntro'),foot=document.getElementById('eventOfferFooter');
 if(intro)intro.innerHTML='<div class="offer-services">'+[
 ['delivery','Livraison du matériel','Equipment delivery','Nous apportons tout le matériel.','We bring all the materials.'],
 ['setup','Installation sur place','On-site setup','Nous préparons et installons votre activité.','We prepare and set up your activity.'],
 ['pickup','Récupération du matériel','Equipment pickup','Nous récupérons le matériel après l’événement.','We collect the equipment after the event.']
 ].map(([icon,fr,en,df,de])=>'<div class="offer-service"><span class="offer-art">'+offerIcon(icon)+'</span><div><strong>'+safeText(offerT(fr,en))+'</strong><p>'+safeText(offerT(df,de))+'</p></div></div>').join('')+'</div><div class="offer-highlights"><span>'+offerIcon('check')+safeText(offerT('Les participants conservent leur propre œuvre d’art !','Participants keep their own artwork!'))+'</span><span>'+offerIcon('check')+safeText(offerT('Réduction pour les groupes de 30 participants et plus.','Discount for groups of 30 participants or more.'))+'</span></div>';
 if(foot)foot.innerHTML='<div><strong>'+safeText(offerT('Tarifs de base sans animateur.','Base rates without a facilitator.'))+'</strong><p>'+safeText(offerT('Les prix sont des tarifs de départ, plus taxes. Votre devis final sera personnalisé.','Prices are starting rates, plus tax. Your final quote will be personalized.'))+'</p></div><button type="button" class="btn btn-teal" onclick="prefillPrivateEventType(\'\')">'+safeText(offerT('Parlons de votre projet','Let’s plan your event'))+'</button>';
}
function renderEventOptions(){
 const grid=document.getElementById('eventOptionsGrid');if(!grid)return;renderEventOfferIntro();
 if(eventOptionsError){grid.innerHTML='<div class="event-offers-empty" role="status"><p>'+safeText(offerT('Impossible de charger les options.','Unable to load the offerings.'))+'</p><button type="button" class="btn btn-ghost" onclick="reloadEventOptions()">'+safeText(offerT('Réessayer','Try again'))+'</button></div>';return;}
 grid.innerHTML=eventOptions.map((o,i)=>{
  const unit=o.priceUnit==='group'?offerT('par groupe','per group'):offerT('par personne','per person'),includes=offerT(o.includes,o.translations?.en?.includes||o.includes);
  return '<article class="fixed-event-offer'+(i<2?' offer-wide':'')+'" data-offering="'+safeAttr(o.id)+'"><div class="offer-top"><span class="offer-art">'+offerIcon(o.icon)+'</span><span class="offer-number">'+String(i+1).padStart(2,'0')+'</span></div><h3>'+safeText(offerTitle(o))+'</h3><div class="offer-price"><span>'+safeText(offerT('À partir de','From'))+'</span><div><strong>'+safeText(offerPrice(o.price))+'</strong><small>'+safeText(unit)+'</small></div></div><div class="offer-facts"><span>'+safeText(offerT(o.durationHours+' heures',o.durationHours+' hours'))+'</span>'+(o.minimumParticipants?'<span>'+safeText(offerT('À partir de '+o.minimumParticipants+' participants',o.minimumParticipants+'+ participants'))+'</span>':'')+'</div><ul class="offer-includes">'+includes.map(item=>'<li>'+offerIcon('check')+'<span>'+safeText(item)+'</span></li>').join('')+'</ul>'+(o.facilitatedPrice?'<div class="offer-facilitator"><span>'+safeText(offerT('Avec animateur sur place','With an on-site facilitator'))+'</span><strong>'+safeText(offerT('À partir de','From')+' '+offerPrice(o.facilitatedPrice)+' / '+offerT('personne','person'))+'</strong></div>':'')+'<button type="button" class="btn btn-orange offer-action" onclick="selectEventOption(\''+safeAttr(o.id)+'\')">'+safeText(offerT('Demander un devis','Request a quote'))+' <span aria-hidden="true">→</span></button></article>';
 }).join('')||'<div class="event-offers-empty"><p>'+safeText(offerT('Parlez-nous de votre occasion.','Tell us about your occasion.'))+'</p><a class="btn btn-teal" href="#/event-builder">'+safeText(offerT('Demander un devis','Request a quote'))+'</a></div>';
}
async function reloadEventOptions(){await loadEventOptions();renderEventOptions();initScrollEffects();}
function selectEventOption(id){const o=eventOptions.find(item=>item.id===id);if(o)prefillPrivateEventType(offerTitle(o),o);}
function selectedEventOfferingTitle(){const o=eventOptions.find(item=>item.id===eventBuilderState.offeringId);return o?offerTitle(o):'';}
