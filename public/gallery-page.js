(() => {
'use strict';
const T=(fr,en)=>I18n.language()==='en'?en:fr;
const root=()=>document.getElementById('galleryPageContent');
let route, pollTimer, photos=[], group='', visible=[], count=24, dialog, focusReturn, current=0;
const label=cat=>T(cat?.fr||'Photos',cat?.en||'Photos');
const text=(tag,parent,value,cls)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!=null)n.textContent=value;parent.append(n);return n;};
const button=(parent,label,fn,cls)=>{const n=text('button',parent,label,cls);n.type='button';n.addEventListener('click',fn);return n;};
const imgUrl=url=>typeof url==='string'&&/^\/api\/gallery\/image\/[a-f0-9]{32}\/[a-f0-9]{32}\/(?:thumb|large)$/.test(url);
function leave(){route?.abort();clearInterval(pollTimer);if(dialog?.open)dialog.close();dialog=null;photos=[];visible=[];}
function caption(item){return label(item.category);}
function lightbox(index,trigger){
  current=index;focusReturn=trigger;
  if(!dialog){
    dialog=text('dialog',root(),null,'arty-gallery-lightbox');
    dialog.setAttribute('aria-label',T('Photo en plein écran','Full-size photo'));
    const top=text('div',dialog,null,'arty-gallery-lightbox-top');
    text('span',top,'','arty-gallery-lightbox-count').setAttribute('aria-live','polite');
    button(top,'×',()=>dialog.close(),'arty-gallery-close').setAttribute('aria-label',T('Fermer','Close'));
    const stage=text('div',dialog,null,'arty-gallery-lightbox-stage');
    button(stage,'‹',()=>step(-1),'arty-gallery-prev').setAttribute('aria-label',T('Photo précédente','Previous photo'));
    const image=text('img',stage,null,'arty-gallery-large');image.alt='';
    button(stage,'›',()=>step(1),'arty-gallery-next').setAttribute('aria-label',T('Photo suivante','Next photo'));
    text('p',dialog,'','arty-gallery-lightbox-caption');
    dialog.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();step(e.key==='ArrowLeft'?-1:1);}});
    dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
    dialog.addEventListener('close',()=>{dialog?.querySelector('.arty-gallery-large')?.removeAttribute('src');focusReturn?.focus({preventScroll:true});});
  }
  drawLightbox();
  dialog.showModal();
}
function step(delta){current=(current+delta+visible.length)%visible.length;drawLightbox();}
function drawLightbox(){
  const photo=visible[current];if(!photo)return;
  const image=dialog.querySelector('.arty-gallery-large');
  image.alt=caption(photo);image.src=photo.image;
  dialog.querySelector('.arty-gallery-lightbox-count').textContent=(current+1)+' / '+visible.length;
  dialog.querySelector('.arty-gallery-lightbox-caption').textContent=caption(photo);
  dialog.querySelector('.arty-gallery-prev').disabled=dialog.querySelector('.arty-gallery-next').disabled=visible.length<2;
}
function build(){
  const target=root(), grid=target.querySelector('[data-gallery-grid]');
  const filters=target.querySelector('[data-gallery-filters]');
  filters.replaceChildren();grid.replaceChildren();
  const groups=[...new Map(photos.map(p=>[p.category.id,p.category])).values()].sort((a,b)=>label(a).localeCompare(label(b),I18n.locale()));
  visible=group?photos.filter(p=>p.category.id===group):photos;
  const choose=(id,name)=>{
    const n=button(filters,name,()=>{group=id;count=24;build();filters.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});},'arty-gallery-chip');
    n.setAttribute('aria-pressed',String(group===id));
  };
  choose('',T('Toutes les photos','All photos'));groups.forEach(cat=>choose(cat.id,label(cat)));
  filters.hidden=!groups.length;
  target.querySelector('[data-gallery-count]').textContent=visible.length?visible.length+' '+(visible.length===1?'photo':'photos'):'';
  for(const [index,item] of visible.slice(0,count).entries()){
    const card=button(grid,'',()=>lightbox(index,card),'arty-gallery-tile');
    card.setAttribute('aria-label',caption(item)+' · '+T('Voir la photo','View photo')+' '+(index+1));
    const image=text('img',card);image.src=item.thumbnail;image.alt=caption(item);
    image.width=item.width;image.height=item.height;image.loading=index<4?'eager':'lazy';image.decoding='async';
    const overlay=text('span',card,caption(item),'arty-gallery-tile-label');
    overlay.setAttribute('aria-hidden','true');
  }
  if(!visible.length) {
    const empty=text('div',grid,null,'arty-gallery-empty');
    text('h2',empty,T('De beaux moments à venir','More beautiful moments to come'));
    text('p',empty,T('Notre galerie se remplit au fil de nos ateliers et événements. Revenez bientôt!','Our gallery grows with every workshop and event. Check back soon!'));
  }
  const more=target.querySelector('[data-gallery-more]');more.hidden=count>=visible.length;
}
async function show(){
  leave();group='';count=24;
  const target=root();if(!target)return;
  route=new AbortController();const {signal}=route;
  target.innerHTML='<div class="arty-gallery-shell"></div>';
  const shell=target.firstElementChild;
  const header=text('header',shell,null,'arty-gallery-hero');
  const copy=text('div',header);
  text('p',copy,T('LES MOMENTS ARTY','ARTY MOMENTS'),'arty-gallery-eyebrow');
  text('h1',copy,T('Des couleurs, des sourires.','Colour, creativity & connection.'));
  text('p',copy,T('Retrouvez les créations, les ateliers et les instants partagés avec notre communauté.','Explore the creations, workshops and moments shared with our community.'),'arty-gallery-intro');
  const cta=text('a',header,T('Découvrir nos événements','Explore our events'),'arty-gallery-cta');cta.href=artyLocalizedPath('/events');
  const toolbar=text('div',shell,null,'arty-gallery-toolbar');
  const filters=text('div',toolbar,null,'arty-gallery-filters');filters.dataset.galleryFilters='';filters.setAttribute('role','group');filters.setAttribute('aria-label',T('Albums','Albums'));
  const total=text('span',toolbar,T('Chargement…','Loading…'),'arty-gallery-count');total.dataset.galleryCount='';total.setAttribute('role','status');
  const grid=text('div',shell,null,'arty-gallery-grid');grid.dataset.galleryGrid='';
  const more=button(shell,T('Afficher plus de photos','Load more photos'),()=>{count+=24;build();},'arty-gallery-more');more.dataset.galleryMore='';more.hidden=true;
  let loading=false,initial=true;
  async function refresh(){
    if(signal.aborted||loading)return;
    loading=true;
    try{
      const response=await artyFetch('/api/gallery',{signal,cache:'no-store'});if(!response.ok)throw Error();
      const data=await response.json();if(signal.aborted)return;
      const updated=(data.items||[]).filter(p=>p.category?.id&&imgUrl(p.thumbnail)&&imgUrl(p.image)&&p.width>0&&p.height>0);
      if(!initial&&JSON.stringify(updated)===JSON.stringify(photos))return;
      if(dialog?.open){
        const currentPhoto=visible[current];
        if(updated.some(photo=>photo.image===currentPhoto?.image))return;
        dialog.close();
      }
      photos=updated;
      if(group&&!photos.some(photo=>photo.category.id===group))group='';
      build();initial=false;
    }catch(e){
      if(signal.aborted||!initial)return;
      total.textContent='';grid.replaceChildren();
      const empty=text('div',grid,null,'arty-gallery-empty');
      text('p',empty,T('La galerie est temporairement indisponible.','The gallery is temporarily unavailable.'));
      button(empty,T('Réessayer','Try again'),refresh,'arty-gallery-more');
    }finally{loading=false;}
  }
  window.addEventListener('focus',refresh,{signal});
  window.addEventListener('storage',event=>{if(event.key==='arty-gallery-synced')void refresh();},{signal});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();},{signal});
  pollTimer=setInterval(()=>{if(!document.hidden)void refresh();},30000);
  await refresh();
}
let adminRevision=0;
async function admin(){
  const panel=document.getElementById('adminGalleryPanel');if(!panel||currentUser?.role!=='admin')return;
  const revision=++adminRevision;
  panel.replaceChildren();
  const box=text('section',panel,null,'admin-form-card arty-gallery-admin');
  text('h2',box,T('Galerie Google Drive','Google Drive gallery'));
  text('p',box,T('Les photos approuvées dans le dossier désigné apparaissent automatiquement sur le site. Les sous-dossiers deviennent des albums.','Approved photos in the designated folder appear automatically on the website. Subfolders become albums.'));
  const status=text('div',box,T('Chargement…','Loading…'),'arty-gallery-admin-status');status.setAttribute('role','status');
  const actions=text('div',box,null,'arty-gallery-admin-actions');
  const connect=button(actions,T('Connecter Google Drive','Connect Google Drive'),async()=>{
    connect.disabled=true;
    try{
      const r=await artyFetch('/api/admin/gallery/oauth/start',{method:'POST',headers:authH(),cache:'no-store'});
      if(!r.ok)throw Error();
      const result=await r.json(),url=new URL(result.url);
      if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth')throw Error();
      location.assign(url.href);
    }catch{connect.disabled=false;status.textContent=T('Impossible de démarrer la connexion.','Could not start the connection.');}
  },'btn btn-teal btn-sm');connect.hidden=true;
  const disconnect=button(actions,T('Déconnecter','Disconnect'),async()=>{
    if(!confirm(T('Masquer la galerie et supprimer son autorisation locale?','Hide the gallery and remove its local authorization?')))return;
    disconnect.disabled=true;
    try{const r=await artyFetch('/api/admin/gallery/oauth/disconnect',{method:'POST',headers:authH(),cache:'no-store'});if(!r.ok)throw Error();await refresh();}
    catch{disconnect.disabled=false;status.textContent=T('Impossible de déconnecter.','Could not disconnect.');}
  },'btn btn-outline btn-sm');disconnect.hidden=true;
  const callback=new URL(location.href),result=callback.searchParams.get('galleryOAuth');
  if(result){
    const messages={connected:T('Google Drive connecté.','Google Drive connected.'),wrong_google_account:T('Utilisez le compte Google désigné.','Use the designated Google account.'),drive_access_denied:T('Le compte doit avoir accès au dossier.','The account must have access to the folder.'),missing_drive_consent:T('Autorisez la lecture de Google Drive.','Grant Google Drive read access.')};
    text('p',box,messages[result]||T('Connexion interrompue. Réessayez.','Connection interrupted. Try again.'));
    callback.searchParams.delete('galleryOAuth');history.replaceState(history.state,'',callback.href);
  }
  const sync=button(actions,T('Synchroniser maintenant','Sync now'),async()=>{
    sync.disabled=true;
    try{
      const res=await artyFetch('/api/admin/gallery/sync',{method:'POST',headers:authH(),cache:'no-store'});
      if(!res.ok)throw Error();
      await refresh();
    }catch{status.textContent=T('Impossible de lancer la synchronisation.','Could not start synchronization.');sync.disabled=false;}
  },'btn btn-teal btn-sm');sync.disabled=true;
  button(actions,T('Actualiser le statut','Refresh status'),()=>refresh(),'btn btn-outline btn-sm');
  const view=text('a',actions,T('Voir la galerie','View gallery'),'btn btn-outline btn-sm');view.href=artyLocalizedPath('/gallery');view.target='_blank';view.rel='noopener';
  const setup=text('div',box,null,'arty-gallery-admin-help');
  text('h3',setup,T('Connexion sécurisée','Secure connection'));
  text('p',setup,T('Partagez uniquement le dossier de publication avec le compte Google désigné (Lecteur). Ne partagez jamais vos identifiants ou clés dans les messages.','Share only the publication folder with the designated Google account (Viewer). Never share credentials or keys in messages.'));
  const link=text('a',setup,'Google Drive');link.href='https://drive.google.com/';link.target='_blank';link.rel='noopener';
  let notifiedSync='';
  async function refresh(){
    try{
      const r=await artyFetch('/api/admin/gallery',{headers:authH(),cache:'no-store'});if(!r.ok)throw Error();
      const data=await r.json();if(revision!==adminRevision||!panel.contains(box)||currentUser?.role!=='admin')return;
      status.replaceChildren();
      text('strong',status,!data.configured?T('Configuration requise','Setup required'):!data.connected?T('Connectez Google Drive','Connect Google Drive'):data.running?T('Synchronisation en cours…','Synchronizing…'):data.error?T('Vérifiez la connexion Google Drive','Check your Google Drive connection'):data.lastSync?T('Galerie connectée','Gallery connected'):T('Prête pour la première synchronisation','Ready for first sync'));
      text('p',status,T('Photos publiées : ','Published photos: ')+data.count+' · '+T('En attente : ','Pending: ')+data.pending+' · '+T('Ignorées : ','Skipped: ')+data.skipped);
      if(Number.isFinite(data.detected))text('p',status,T('Photos détectées dans Drive : ','Photos detected in Drive: ')+data.detected);
      if(data.lastSync)text('p',status,T('Dernière synchronisation : ','Last synchronization: ')+new Date(data.lastSync).toLocaleString(I18n.locale()));
      if(!data.running&&data.lastSync&&notifiedSync!==data.lastSync){
        notifiedSync=data.lastSync;try{localStorage.setItem('arty-gallery-synced',data.lastSync);}catch{}
      }
      if(Array.isArray(data.diagnostics)&&data.diagnostics.length){
        const issues=text('details',status);issues.open=true;
        text('summary',issues,T('Photos non importées','Photos not imported'));
        const messages={
          unsupported_image_type:T('Format non pris en charge','Unsupported image format'),
          image_too_large:T('Fichier supérieur à 30 Mo','File exceeds 30 MB'),
          missing_file_size:T('Taille de fichier indisponible','File size unavailable'),
          download_not_allowed:T('Téléchargement interdit par Drive','Download restricted by Drive'),
          missing_file_revision:T('Version de fichier indisponible','File revision unavailable'),
          image_pixel_limit:T('Résolution supérieure à 64 mégapixels','Resolution exceeds 64 megapixels'),
          image_format_unavailable:T('Format non décodable sur le serveur. Essayez JPG.','Format cannot be decoded on the server. Try JPG.'),
          image_decode_failed:T('Image illisible. Essayez de réexporter en JPG.','Image could not be decoded. Try re-exporting as JPG.'),
          image_output_too_large:T('Image optimisée trop volumineuse','Optimized image is too large'),
          drive_access_denied:T('Accès au fichier refusé','File access denied'),
          google_auth_failed:T('Autorisation Google expirée','Google authorization expired'),
          drive_request_failed:T('Téléchargement temporairement impossible','Temporary download failure')
        };
        const list=text('ul',issues);
        for(const issue of data.diagnostics)text('li',list,(issue.name||'Photo')+' · '+(messages[issue.code]||T('Échec de l’importation','Import failed'))+' ('+issue.code+')');
      }
      if(data.googleEmail)text('p',status,T('Compte Google : ','Google account: ')+data.googleEmail);
      if(data.folderId)text('p',status,T('Dossier : ','Folder: ')+data.folderId);
      if(data.error)text('p',status,T('Code de diagnostic : ','Diagnostic code: ')+data.error);
      if(!data.configured)text('p',status,T('Configurez le dossier, le client OAuth et le compte Google désigné dans Render.','Configure the folder, OAuth client and designated Google account in Render.'));
      connect.hidden=data.mode!=='oauth'||!data.configured;connect.disabled=data.running;
      connect.textContent=data.connected?T('Reconnecter Google Drive','Reconnect Google Drive'):T('Connecter Google Drive','Connect Google Drive');
      disconnect.hidden=data.mode!=='oauth'||!data.connected;disconnect.disabled=data.running;
      sync.disabled=!data.connected||data.running;
      if(data.running&&panel.style.display!=='none')setTimeout(()=>{if(revision===adminRevision&&panel.style.display!=='none'&&location.hash==='#/admin')refresh();},3000);
    }catch{if(revision===adminRevision)status.textContent=T('Statut indisponible.','Status unavailable.');}
  }
  await refresh();
}
window.ArtyGallery={show,leave,admin};
})();
