/* Individual Google Workspace in the sales CRM */
(() => {
  'use strict';
  const sales='/api/admin/crm/sales', base=sales+'/workspace';
  const state={ref:null,epoch:0};
  let activeComposer=null;
  function signaturePreview(host,data,lang){
    host.replaceChildren();
    if(data.enabled===false){el('small',host,{textContent:T('Signature disabled','Signature désactivée')});return;}
    const card=el('div',host,{className:'arty-email-signature-preview'});
    if(data.showLogo!==false)el('img',card,{src:'/logoarty.png',alt:'Arty Création',width:96});
    const copy=el('div',card,{className:'arty-email-signature-copy'});
    el('strong',copy,{className:'arty-email-signature-name',textContent:data.name||currentUser.name||''});
    if(lang==='fr'?data.titleFr:data.titleEn)el('span',copy,{textContent:lang==='fr'?data.titleFr:data.titleEn});
    el('b',copy,{textContent:'Arty Création'});
    if(data.phone)el('span',copy,{textContent:data.phone});
    if(data.showEmail!==false&&(data.email||currentUser.email))el('span',copy,{textContent:data.email||currentUser.email});
    el('span',copy,{className:'arty-email-signature-link',textContent:'creationarty.com'});
    if(data.showInstagram)el('span',copy,{className:'arty-email-signature-link',textContent:'@creation.arty'});
  }
  async function signatureSettings(host){
    const data=await api('/signature');
    if(!host.isConnected)return;
    const panel=el('section',host,{className:'arty-signature-settings'});
    const header=el('div',panel,{className:'arty-compose-heading'});
    el('h2',header,{textContent:T('Email signature','Signature de courriel')});
    el('p',header,{textContent:T('Customize your signature. Your verified account name and email are used automatically.','Personnalisez votre signature. Le nom et le courriel du compte vérifié sont utilisés automatiquement.')});
    const grid=el('div',panel,{className:'arty-signature-grid'});
    const form=el('form',grid,{className:'crm-workspace-form'});
    const inputs={};
    for(const [key,title,max] of [['titleEn',T('Job title (English)','Titre du poste (anglais)'),100],['titleFr',T('Job title (French)','Titre du poste (français)'),100],['phone',T('Business phone (optional)','Téléphone professionnel (facultatif)'),60]]){
      inputs[key]=field(form,title,{value:data[key]||'',maxLength:max,...(key==='phone'&&{type:'tel'})});
    }
    for(const [key,title] of [['enabled',T('Include my signature','Inclure ma signature')],['showLogo',T('Show Arty logo','Afficher le logo Arty')],['showEmail',T('Show business email','Afficher le courriel professionnel')],['showInstagram',T('Show Instagram','Afficher Instagram')]]){
      inputs[key]=field(form,title,{type:'checkbox',checked:data[key]===true});
      inputs[key].parentElement.classList.add('arty-signature-toggle');
    }
    const preview=el('section',grid,{className:'arty-signature-paper'});
    el('h3',preview,{textContent:T('Live preview','Aperçu en direct')});
    const lang=controls(T('Signature language','Langue de la signature'),[['en','English'],['fr','Français']],preview,I18n.language?.()==='fr'?'fr':'en');
    const output=el('div',preview);
    const values=()=>Object.fromEntries(Object.entries(inputs).map(([key,input])=>[key,input.type==='checkbox'?input.checked:input.value.trim()]));
    const redraw=()=>signaturePreview(output,{...data,...values()},lang.value);
    form.oninput=redraw;lang.onchange=redraw;redraw();
    const status=el('p',form,{role:'status'});
    const save=el('button',form,{type:'submit',className:'arty-compose-primary',textContent:T('Save signature','Enregistrer la signature')});
    form.onsubmit=e=>{e.preventDefault();act(save,async()=>{await api('/signature','PUT',values());status.textContent=T('Signature saved.','Signature enregistrée.');},(message,error)=>{status.textContent=message;status.setAttribute('role',error?'alert':'status');});};
  }
  const T=(en,fr)=>I18n.language?.()==='en'?en:fr;
  const words=()=>({
    connected:T('Connected','Connecté'),reconnect:T('Reconnect required','Reconnexion requise'),
    disconnected:T('Disconnected','Déconnecté'),revoking:T('Revoking access','Révocation de l’accès'),
    pending:T('Pending','En attente'),healthy:T('Up to date','À jour'),ambiguous:T('Review duplicate customer emails','Vérifiez les courriels clients en double'),
    attention:T('Needs attention','À vérifier'),paused:T('Paused','En pause'),synced:T('Synced','Synchronisé'),
    draft:T('Draft','Brouillon'),queued:T('Scheduled','Planifié'),sending:T('Sending','Envoi en cours'),sent:T('Accepted by Gmail','Accepté par Gmail'),
    failed:T('Rejected · can retry','Refusé · réessai possible'),uncertain:T('Check Gmail Sent before any retry','Vérifiez les messages envoyés dans Gmail avant tout réessai'),
    cancelled:T('Cancelled','Annulé'),meeting:T('Meeting','Rencontre'),followup:T('Follow-up','Suivi'),reminder:T('Reminder','Rappel'),
  });
  const label=value=>words()[value]||value;
  const human=date=>date?new Date(date).toLocaleString(T('en-CA','fr-CA')):'';

  function el(tag,parent,props={}) {
    const node=document.createElement(tag);
    for(const [name,value] of Object.entries(props)){
      if(name.startsWith('aria-'))node.setAttribute(name,value);
      else node[name]=value;
    }
    parent?.append(node);
    return node;
  }
  function field(parent,title,props={},tag='input') {
    const wrap=el('label',parent);
    el('span',wrap,{textContent:title});
    return el(tag,wrap,props);
  }
  function button(parent,text,handler,primary=false) {
    return el('button',parent,{type:'button',textContent:text,className:'btn btn-sm '+(primary?'btn-orange':'btn-ghost'),onclick:handler});
  }
  function feedback(text,error=false) {
    if(!state.notice)return;
    state.notice.textContent=text;
    state.notice.setAttribute('role',error?'alert':'status');
  }
  async function act(control,work,report=feedback) {
    if(control.disabled)return;
    control.disabled=true;report('');
    try{await work();}catch(error){report(error.message,true);}
    finally{control.disabled=false;}
  }
  async function api(path,method='GET',body,which=base) {
    const headers={...authH()};
    if(body!==undefined)headers['Content-Type']='application/json';
    const response=await artyFetch(which+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    if(!response.ok){
      const payload=await response.json().catch(()=>({}));
      throw new Error(payload.error||T('Could not complete the Workspace request.','Impossible de traiter la demande Workspace.'));
    }
    return response.status===204?null:response.json();
  }
  function opportunityPath() { return (state.ref.direct?'/contacts/':'/opportunities/')+state.ref.id; }
  function controls(name,values,parent,choice) {
    const list=field(parent,name,{'aria-label':name},'select');
    for(const [value,textContent] of values)el('option',list,{value,textContent});
    if(choice)list.value=choice;
    return list;
  }
  function settingsLink(host){
    return button(host,T('Google Workspace settings','Paramètres Google Workspace'),()=>window.ARTYCRM.section('workspace'));
  }
  function connectionHint(host,account,feature){
    const connected=account?.status==='connected';
    const features=account?.features||[];
    const available=connected&&features.includes(feature)&&(feature!=='send'||account.sendEnabled);
    if(available)return;
    const hint=el('div',host,{className:'arty-workspace-hint',role:'status'});
    el('span',hint,{textContent:!connected?
      T('Google Workspace is not connected.','Google Workspace n’est pas connecté.'):
      feature==='calendar'?T('Google Calendar access is not enabled.','L’accès à Google Agenda n’est pas activé.'):
      T('Gmail sending is not enabled.','L’envoi via Gmail n’est pas activé.')});
    settingsLink(hint);
  }
  async function status() {
    const mount=state.mount;
    const accountResult=await api('/status');
    if(mount!==state.mount)return;
    state.account=accountResult;
    if(!state.profile?.isConnected)return;
    const account=state.account;
    state.profile.replaceChildren();
    el('h3',state.profile,{textContent:T('Google Workspace connection','Connexion Google Workspace')});
    el('p',state.profile,{className:'crm-workspace-email',textContent:[account.email,label(account.status)].filter(Boolean).join(' · ')});
    if(account.unread)el('p',state.profile,{className:'crm-workspace-badge',textContent:T('Unread sales conversations ','Conversations commerciales non lues ')+account.unread});
    if(!account.configured){
      el('p',state.profile,{textContent:T('Google Workspace setup is required.', 'La configuration de Google Workspace est requise.')});
      return;
    }
    const row=el('div',state.profile,{className:'crm-workspace-actions'});
    button(row,T('Refresh connection','Actualiser la connexion'),event=>act(event.currentTarget,status));
    if(!account.allowed){
      el('p',state.profile,{textContent:T('Use the approved work email on your CRM account.','Utilisez le courriel professionnel approuvé sur votre compte CRM.')});
      return;
    }
    const settings=el('details',state.profile,{open:account.status==='disconnected'||account.status==='reconnect'});
    el('summary',settings,{textContent:T('Connection permissions','Autorisations de connexion')});
    const available=[['send',T('Send through Gmail','Envoyer via Gmail')],['calendar',T('Sync CRM events to my Calendar','Synchroniser mes événements CRM au calendrier')]];
    if(account.syncAllowed)available.push(['sync',T('Automatically sync emails with CRM contacts','Synchroniser automatiquement les courriels des contacts CRM')]);
    const choices=available.map(([key,title])=>[key,field(settings,title,{type:'checkbox',
      checked:account.features?.includes(key)||(!account.features?.length&&key!=='sync')})]);
    button(settings,account.status==='disconnected'?T('Connect my Google account','Connecter mon compte Google'):T('Reconnect Google','Reconnecter Google'),event=>{
      const popup=window.open('about:blank','arty-google-workspace','popup,width=560,height=740');
      act(event.currentTarget,async()=>{
        try{
          const {url}=await api('/connect','POST',{features:choices.filter(([,input])=>input.checked).map(([key])=>key)});
          const target=new URL(url);
          if(target.origin!=='https://accounts.google.com')throw new Error(T('Google sign-in unavailable.','Connexion Google indisponible.'));
          if(popup)popup.location.assign(target.href);
          else {
            el('a',row,{href:target.href,target:'_blank',rel:'noopener',textContent:T('Open Google sign-in','Ouvrir la connexion Google')});
            feedback(T('Return here and refresh the connection after Google consent.','Après le consentement Google, revenez ici et actualisez la connexion.'));
          }
        }catch(error){popup?.close();throw error;}
      });
    },true).disabled=account.status==='revoking';
    if(['connected','reconnect'].includes(account.status))button(row,T('Disconnect','Déconnecter'),event=>act(event.currentTarget,async()=>{
      if(!confirm(T('Disconnect Google and cancel unsent scheduled emails?','Déconnecter Google et annuler les courriels planifiés non envoyés?')))return;
      await api('/connection','DELETE');
      await status();
      await refreshRecord();
    }));
  }

  async function find(search,select) {
    const current=select.value;
    const {records}=await api('/records?'+new URLSearchParams({kind:'opportunity',q:search.value,sort:'name'}),'GET',undefined,sales);
    select.replaceChildren();
    el('option',select,{value:'',textContent:T('Choose an opportunity','Choisir une opportunité')});
    if(state.ref&&!records.some(row=>row.id===state.ref.id))el('option',select,{value:state.ref.id,textContent:state.ref.name});
    for(const rec of records)el('option',select,{value:rec.id,textContent:rec.name});
    select.value=current||state.ref?.id||'';
  }

  function recordTabs(host) {
    const top=el('div',host,{className:'crm-workspace-actions'});
    if(!state.embedded){
      el('h3',top,{textContent:state.ref.name});
      if(state.account?.unread)el('small',top,{className:'crm-workspace-badge',textContent:T('Unread ','Non lus ')+state.account.unread});
    }
    button(top,T('Refresh activity','Actualiser l’activité'),event=>act(event.currentTarget,async()=>{await status();await refreshRecord();}));
    const tabs=el('div',host,{className:'crm-workspace-actions'});
    if(state.embedded||state.ref.direct)tabs.remove();
    for(const [key,title] of (state.embedded||state.ref.direct?[]:[['mail',T('Email','Courriel')],['calendar','Calendar']])){
      button(tabs,key==='calendar'?T('Calendar','Calendrier'):title,()=>{state.tab=key;refreshRecord();},state.tab===key)
        .setAttribute('aria-pressed',String(state.tab===key));
    }
    return el('section',host,{className:'crm-workspace-record'});
  }

  async function open(id,direct=false) {
    const record=await api('/records/'+id,'GET',undefined,sales);
    state.ref={id:record.id,name:record.name,direct};
    if(state.select){
      if(![...state.select.options].some(option=>option.value===id))el('option',state.select,{value:id,textContent:record.name});
      state.select.value=id;
    }
    await refreshRecord();
  }

  async function refreshRecord() {
    if(!state.ref||!state.detail?.isConnected)return;
    const epoch=++state.epoch;
    state.detail.replaceChildren();
    const area=recordTabs(state.detail);
    connectionHint(area,state.account,state.tab==='calendar'?'calendar':'send');
    try{
      const data=await api(opportunityPath()+'/'+state.tab);
      if(epoch!==state.epoch||!area.isConnected)return;
      const intent=state.intent;
      state.intent=null;
      if(state.tab==='mail'){
        const editor=mailPanel(area,data);
        const target=intent?.threadId&&data.threads.find(item=>item.id===intent.threadId);
        if(target)await thread(editor,data,target);
        else if(intent?.draftId){
          const entry=await api('/drafts/'+intent.draftId);
          if(entry.status==='draft')await composer(editor,data,entry);
        }else if(intent?.compose)await composer(editor,data,null,null,intent);
      } else {
        const editor=calendarPanel(area,data);
        if(intent?.schedule)meeting(editor,null,intent.day);
      }
    }catch(error){if(epoch===state.epoch)el('p',area,{role:'alert',textContent:error.message});}
  }

  function actionDraft(row,entry) {
    const path='/drafts/'+entry.id;
    const actions=el('div',row,{className:'crm-workspace-actions'});
    if(entry.status==='failed'&&state.account.sendEnabled)button(actions,T('Retry rejected send','Réessayer l’envoi refusé'),event=>act(event.currentTarget,async()=>{
      if(confirm(T('Retry this one rejected email?','Réessayer ce seul courriel refusé?'))){
        await api(path+'/retry','POST',{revision:entry.revision});
        await refreshRecord();
      }
    }));
    if(entry.status==='uncertain'&&state.account.features.includes('sync'))button(actions,T('Check Gmail Sent','Vérifier les envois Gmail'),event=>act(event.currentTarget,async()=>{
      await api(path+'/check-sent','POST',{});
      await refreshRecord();
    }));
    if(['draft','queued','failed'].includes(entry.status))button(actions,T('Cancel','Annuler'),event=>act(event.currentTarget,async()=>{
      if(!confirm(T('Cancel this draft or scheduled email?','Annuler ce brouillon ou courriel planifié?')))return;
      await api(path,'DELETE');await refreshRecord();
    }));
  }

  async function thread(area,record,thread) {
    const path=opportunityPath()+'/threads/'+encodeURIComponent(thread.id)+'/read';
    const data=await api(path,'POST',{});
    if(!area.isConnected)return;
    await status();
    if(!area.isConnected)return;
    area.replaceChildren();
    el('h4',area,{textContent:data.subject||T('Conversation','Conversation')});
    for(const message of data.messages){
      const card=el('article',area,{className:'crm-workspace-item'});
      el('strong',card,{textContent:message.headers.from.join(', ')});
      el('small',card,{textContent:human(message.date)});
      el('p',card,{className:'crm-workspace-snippet',textContent:message.body||message.snippet});
      if(message.quotedText){
        const quoted=el('details',card,{className:'email-quoted-history'});
        el('summary',quoted,{textContent:T('Show quoted history','Afficher l’historique cité')});
        el('p',quoted,{className:'crm-workspace-snippet',textContent:message.quotedText});
      }
      for(const file of message.attachments||[])el('small',card,{textContent:T('Attachment in Gmail · ','Pièce jointe dans Gmail · ')+file.name});
      const actions=el('div',card,{className:'crm-workspace-actions'});
      for(const [mode,title] of [['reply',T('Reply','Répondre')],['reply_all',T('Reply all','Répondre à tous')],['forward',T('Forward','Transférer')]]){
        button(actions,title,event=>act(event.currentTarget,()=>composer(area,record,null,{mode,message})));
      }
    }
  }

  function mailPanel(host,data) {
    const head=el('div',host,{className:'crm-workspace-actions'});
    if(!state.embedded)el('p',head,{textContent:data.contact.name+' · '+data.contact.email});
    else el('small',head,{className:'crm-workspace-email',textContent:data.contact.email});
    const editor=el('section',host,{className:'crm-workspace-editor'});
    button(head,T('New email','Nouveau courriel'),event=>act(event.currentTarget,()=>composer(editor,data)),true);
    if(data.contact.doNotContact)el('p',host,{role:'status',textContent:T('This contact is marked do not contact.','Ce contact est marqué comme ne pas contacter.')});
    const body=el('div',host,{className:'crm-workspace-columns'});
    if(data.watch){
    const inbox=el('section',body);
    el('h4',inbox,{textContent:T('Conversations','Conversations')});
    const syncEnabled=state.account.status==='connected'&&state.account.syncAllowed&&state.account.features.includes('sync');
    if(syncEnabled){
      const row=el('div',inbox,{className:'crm-workspace-actions'});
      el('small',row,{className:'crm-workspace-email',textContent:[T('Automatic sync','Synchronisation automatique'),label(data.watch.state),human(data.watch.lastSyncedAt)].filter(Boolean).join(' · ')});
      button(row,T('Sync now','Synchroniser maintenant'),event=>act(event.currentTarget,async()=>{
        await api(opportunityPath()+'/sync','POST',{});feedback(T('Synchronization queued.','Synchronisation en file d’attente.'));
      }));
      if(!data.threads.length)el('p',inbox,{className:'crm-workspace-email',textContent:T('Customer emails will appear here automatically.','Les courriels du client apparaîtront ici automatiquement.')});
    }else if(state.account.status==='connected'){
      el('p',inbox,{textContent:T('Enable Gmail reading in Settings to automatically receive customer replies.','Activez la lecture Gmail dans les paramètres pour recevoir automatiquement les réponses des clients.')});
      settingsLink(inbox);
    }
    for(const item of data.threads){
      button(inbox,(item.unread?'● ':'')+(item.subject||T('Conversation','Conversation')),event=>act(event.currentTarget,()=>thread(editor,data,item)))
        .classList.add('crm-workspace-thread');
    }
    }
    const queued=el('section',body);
    el('h4',queued,{textContent:T('Drafts and sends','Brouillons et envois')});
    for(const entry of data.drafts){
      const row=el('article',queued,{className:'crm-workspace-item'});
      if(entry.status==='draft')button(row,entry.subject||T('Untitled draft','Brouillon sans titre'),event=>act(event.currentTarget,async()=>{
        await composer(editor,data,await api('/drafts/'+entry.id));
      }));
      else el('strong',row,{textContent:entry.subject||T('Untitled draft','Brouillon sans titre')});
      el('small',row,{textContent:[label(entry.status),entry.sendAt&&human(entry.sendAt)].filter(Boolean).join(' · ')});
      actionDraft(row,entry);
    }
    return editor;
  }

  function plainPaste(event) {
    event.preventDefault();
    document.execCommand('insertText',false,event.clipboardData?.getData('text/plain')||'');
  }
  const split=value=>value.split(/[\s,;]+/).filter(Boolean);
  function dateLocal(raw) {
    const value=new Date(raw);
    return new Date(+value-value.getTimezoneOffset()*60000).toISOString().slice(0,16);
  }
  async function base64(file) {
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onerror=()=>reject(new Error(T('Could not read the file.','Impossible de lire le fichier.')));
      reader.onload=()=>resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(file);
    });
  }

  async function composer(host,record,existing,reply,options={}) {
    const context=options.ref||state.ref;
    const account=options.account||state.account;
    if(activeComposer){activeComposer.focus();return;}
    const [templates,signature]=await Promise.all([api('/templates'),api('/signature')]);
    if(!host.isConnected||activeComposer){activeComposer?.focus();return;}
    const restoreFocus=document.activeElement;
    const modal=el('dialog',document.body,{className:'arty-mail-compose','aria-label':T('Compose email','Rédiger un courriel')});
    activeComposer=modal;
    const header=el('header',modal,{className:'arty-compose-header'});
    const headings=el('div',header,{className:'arty-compose-heading'});
    el('small',headings,{textContent:T('ARTY · EMAIL','ARTY · COURRIEL')});
    const close=button(header,T('Close','Fermer'),()=>requestClose());
    close.className='arty-compose-close';
    const body=el('div',modal,{className:'arty-compose-body'});
    const notice=el('p',modal,{className:'arty-compose-notice',role:'status'});
    const report=(message,error=false)=>{notice.textContent=message;notice.setAttribute('role',error?'alert':'status');};
    let busy=false,closed=false,savedFingerprint='';
    function dismiss(){
      if(closed)return;closed=true;
      if(modal.open&&typeof modal.close==='function')modal.close();
      modal.remove();if(activeComposer===modal)activeComposer=null;
      if(restoreFocus?.isConnected)restoreFocus.focus();
    }
    function requestClose(){
      if(busy)return;
      if(savedFingerprint!==fingerprint()&&!confirm(T('Close without saving your latest changes?','Fermer sans enregistrer vos dernières modifications?')))return;
      dismiss();
    }
    modal.addEventListener('cancel',event=>{event.preventDefault();requestClose();});
    modal.addEventListener('close',dismiss);
    async function perform(work){
      if(busy)return;
      busy=true;report('');
      const enabled=[...modal.querySelectorAll('button,input,select,textarea')].filter(node=>!node.disabled);
      enabled.forEach(node=>node.disabled=true);
      const editable=editor.contentEditable;editor.contentEditable='false';
      try{await work();}catch(error){report(error.message,true);}
      finally{busy=false;enabled.forEach(node=>node.disabled=false);editor.contentEditable=editable;}
    }
    const info=existing?.content||{};
    const mode=reply?.mode||info.mode||'new';
    const anchored=reply?.message?.headers;
    const draftId=existing?.id||crypto.randomUUID(), linkedId=context.id, direct=context.direct;
    let revision=existing?.revision||0;
    el('h2',headings,{textContent:mode==='forward'?T('Forward email','Transférer le courriel'):
      mode.startsWith('reply')?T('Reply to conversation','Répondre à la conversation'):T('Email composer','Rédiger un courriel')});
    el('p',headings,{textContent:record.contact.name+' · '+record.contact.email});
    const form=el('form',body,{className:'crm-workspace-form arty-compose-form'});
    const grid=el('div',form,{className:'arty-compose-addresses'});
    const sender=el('div',grid,{className:'arty-compose-from'});
    el('span',sender,{textContent:T('From','Expéditeur')});
    el('strong',sender,{textContent:account.email||T('Connect your Google account','Connectez votre compte Google')});
    const to=field(grid,T('To','À'),{value:(info.to||(mode==='forward'?[]:[record.contact.email])).join(', '),readOnly:mode.startsWith('reply')});
    const recipients=el('details',grid,{className:'arty-compose-recipients',open:Boolean(info.cc?.length||info.bcc?.length||mode==='reply_all')});
    el('summary',recipients,{textContent:'Cc / '+T('Bcc','Cci')});
    const cc=field(recipients,'CC',{value:(info.cc||(mode==='reply_all'?[...new Set([...(anchored?.from||[]),...(anchored?.to||[]),...(anchored?.cc||[])])].filter(x=>x!==account.email&&x!==record.contact.email):[])).join(', ')}), bcc=field(recipients,T('BCC','CCI'),{value:(info.bcc||[]).join(', ')});
    const subject=field(grid,T('Subject','Objet'),{value:info.subject||(anchored?(mode==='forward'?'Fwd: ':'')+anchored.subject:''),maxLength:180,readOnly:mode.startsWith('reply')});
    const paper=el('section',form,{className:'arty-compose-paper'});
    const toolbar=el('div',paper,{className:'arty-compose-toolbar'});
    const editor=el('div',paper,{className:'crm-workspace-rich',contentEditable:'true',role:'textbox',
      'aria-label':T('Email message','Message du courriel'),'aria-multiline':'true',onpaste:plainPaste,ondrop:event=>event.preventDefault()});
    editor.innerHTML=info.html||'';
    if(options.quoteUrl&&!existing){
      subject.value=T('Your Arty proposal','Votre proposition Arty');
      editor.textContent=T('Please review your proposal: ','Veuillez consulter votre proposition : ')+options.quoteUrl;
    }
    editor.setAttribute('data-placeholder',T('Write your message…','Rédigez votre message…'));
    for(const [command,title,short] of [['bold',T('Bold','Gras'),'B'],['italic',T('Italic','Italique'),'I'],['underline',T('Underline','Souligné'),'U'],['insertUnorderedList',T('Bullet list','Liste à puces'),'•'],['insertOrderedList',T('Numbered list','Liste numérotée'),'1.']]){
      const node=button(toolbar,title,()=>{editor.focus();document.execCommand(command,false);});
      node.textContent=short;node.title=title;node.setAttribute('aria-label',title);node.onmousedown=event=>event.preventDefault();
    }
    if(mode==='forward'&&reply?.message)el('blockquote',paper,{className:'crm-workspace-snippet',textContent:reply.message.snippet});
    const sig=el('div',paper,{className:'arty-compose-signature'});
    const sigHeader=el('div',sig,{className:'arty-compose-signature-head'});
    el('small',sigHeader,{textContent:T('Automatic email signature','Signature de courriel automatique')});
    const sigLang=controls(T('Language','Langue'),[['en','English'],['fr','Français']],sigHeader,info.signatureLanguage||(I18n.language?.()==='fr'?'fr':'en'));
    const sigPreview=el('div',sig);
    const redraw=()=>signaturePreview(sigPreview,signature,sigLang.value);
    sigLang.onchange=redraw;redraw();
    const advanced=el('details',form,{className:'arty-compose-attachments',open:Boolean(info.attachments?.length)});
    el('summary',advanced,{textContent:T('Attachments','Pièces jointes')});
    const templateArea=el('div',toolbar,{className:'arty-compose-template'});
    const template=controls(T('Template','Modèle'),[['',T('Choose a template','Choisir un modèle')],...templates.map(item=>[item.id,item.title])],templateArea);
    template.onchange=()=>{
      const item=templates.find(row=>row.id===template.value);
      if(!item)return;
      if((subject.value||editor.textContent.trim())&&!confirm(T('Replace the current message with this template?','Remplacer le message actuel par ce modèle?'))){template.value='';return;}
      if(!subject.readOnly)subject.value=item.subject;
      editor.innerHTML=item.html;
    };
    if(mode==='new'){
      const drafts={
        quote:{label:T('Proposal follow-up','Suivi du devis'),body:T('I’m following up on the Arty proposal. Do you have any questions or changes you’d like us to review?','Je fais un suivi sur la proposition Arty. Avez-vous des questions ou des modifications à nous faire parvenir?')},
        meeting:{label:T('Meeting follow-up','Suivi de rencontre'),body:T('Thank you for taking the time to meet. Here are the next steps we discussed.','Merci d’avoir pris le temps de nous rencontrer. Voici les prochaines étapes dont nous avons discuté.')},
        event:{label:T('Confirming event details','Confirmation des détails'),body:T('Could you confirm the preferred date, venue and number of participants so we can prepare for your event?','Pourriez-vous confirmer la date souhaitée, le lieu et le nombre de participants afin que nous puissions préparer votre événement?')},
      };
      const assist=controls(T('Draft starters','Exemples de brouillons'),[['','—'],...Object.entries(drafts).map(([key,value])=>[key,value.label])],templateArea);
      assist.onchange=()=>{
        const draft=drafts[assist.value];
        if(!draft)return;
        if((subject.value||editor.textContent.trim())&&!confirm(T('Replace the subject and draft text?','Remplacer l’objet et le texte du brouillon?'))){assist.value='';return;}
        subject.value=draft.label;
        editor.replaceChildren();
        el('p',editor,{textContent:T('Hello ','Bonjour ')+record.contact.name+','});
        el('p',editor,{textContent:draft.body});
      };
      void api('/draft-assist','GET',undefined,sales).then(config=>{
        if(!config.enabled||!templateArea.isConnected)return;
        button(templateArea,T('Suggest an alternate draft','Proposer un autre brouillon'),event=>act(event.currentTarget,async()=>{
          if(!assist.value){assist.focus();return;}
          if((subject.value||editor.textContent.trim())&&!confirm(T('Replace the subject and draft text?','Remplacer l’objet et le texte du brouillon?')))return;
          const suggestion=await api('/draft-assist','POST',{purpose:assist.value,language:I18n.language?.()==='fr'?'fr':'en'},sales);
          if(!editor.isConnected)return;
          subject.value=suggestion.subject;
          editor.replaceChildren();
          el('p',editor,{textContent:T('Hello ','Bonjour ')+record.contact.name+','});
          for(const line of suggestion.body.split(/\n+/).filter(Boolean))el('p',editor,{textContent:line});
        },report));
      }).catch(()=>{});
    }
    const files=el('fieldset',advanced||form);
    el('legend',files,{textContent:direct?T('Contact attachments','Pièces jointes du contact'):
      T('Opportunity attachments','Pièces jointes de l’opportunité')});
    const selected=new Map();
    function draw(list,checked=[]) {
      files.querySelectorAll('label').forEach(label=>label.remove());
      selected.clear();
      for(const item of list)selected.set(item.id,field(files,item.name,{type:'checkbox',checked:checked.includes(item.id)}));
    }
    draw(record.attachments||[],info.attachments||[]);
    const pick=field(advanced||form,T('Upload PDF, PNG or JPEG','Téléverser un PDF, PNG ou JPEG'),{type:'file',accept:'application/pdf,image/png,image/jpeg'});
    button(advanced||form,T('Add attachment','Ajouter une pièce jointe'),event=>act(event.currentTarget,async()=>{
      const file=pick.files[0];
      if(!file||file.size>2097152)throw new Error(T('Choose a file up to 2 MiB.','Choisissez un fichier de 2 Mio maximum.'));
      const before=[...selected].filter(([,control])=>control.checked).map(([id])=>id);
      await api('/records/'+linkedId+'/attachments','POST',{name:file.name,base64:await base64(file)},sales);
      const latest=await api((direct?'/contacts/':'/opportunities/')+linkedId+'/mail');
      const added=latest.attachments.filter(item=>!selected.has(item.id)).map(item=>item.id);
      draw(latest.attachments,[...before,...added]);pick.value='';
    },report));
    const data=()=>({...(direct?{contactId:linkedId}:{opportunityId:linkedId}),mode,anchor:reply?.message?.id||info.anchor,
      to:split(to.value),cc:split(cc.value),bcc:split(bcc.value),subject:subject.value,html:editor.innerHTML,signatureLanguage:sigLang.value,
      attachments:[...selected].filter(([,control])=>control.checked).map(([id])=>id)});
    const fingerprint=()=>JSON.stringify(data());
    savedFingerprint=fingerprint();
    async function save(){
      const next=await api('/drafts/'+draftId,'PUT',{revision,...data()});
      revision=next.revision;savedFingerprint=fingerprint();return next;
    }
    const footer=el('footer',form,{className:'arty-compose-footer'});
    const actions=el('div',footer,{className:'arty-compose-actions'});
    const sendable=account.status==='connected'&&account.sendEnabled&&account.features.includes('send')&&!record.contact.doNotContact;
    const send=button(actions,T('Send now','Envoyer maintenant'),()=>perform(()=>submit(false)),true);
    send.className='arty-compose-primary';send.disabled=!sendable;
    const schedulePanel=el('details',actions,{className:'arty-compose-schedule'});
    el('summary',schedulePanel,{textContent:T('Schedule','Planifier')});
    const schedule=field(schedulePanel,T('Send later (local time)','Envoyer plus tard (heure locale)'),{type:'datetime-local'});
    button(schedulePanel,T('Schedule send','Planifier l’envoi'),()=>perform(()=>submit(true)),true).disabled=!sendable;
    el('button',actions,{type:'submit',className:'arty-compose-secondary',textContent:T('Save draft','Enregistrer le brouillon')});
    form.noValidate=true;
    form.onsubmit=event=>{event.preventDefault();perform(async()=>{await save();report(T('Draft saved.','Brouillon enregistré.'));});};
    button(actions,T('Cancel','Annuler'),requestClose).className='arty-compose-secondary';
    if(!sendable){
      if(record.contact.doNotContact)el('small',footer,{textContent:T('This contact is marked do not contact.','Ce contact est marqué comme ne pas contacter.')});
      else{
        el('small',footer,{textContent:T('Gmail sending is unavailable. You can still save a draft.','L’envoi via Gmail est indisponible. Vous pouvez enregistrer un brouillon.')});
        button(footer,T('Google Workspace settings','Paramètres Google Workspace'),()=>{
          if(savedFingerprint!==fingerprint()&&!confirm(T('Leave without saving your latest changes?','Quitter sans enregistrer vos dernières modifications?')))return;
          dismiss();window.ARTYCRM.section('workspace');
        });
      }
    }
    async function submit(later){
      if(!sendable)return;
      if(!to.value.trim()||!subject.value.trim()||!editor.textContent.trim())throw new Error(T('Add a recipient, subject and message before sending.','Ajoutez un destinataire, un objet et un message avant l’envoi.'));
      if(later&&(!schedule.value||!Number.isFinite(+new Date(schedule.value))))throw new Error(T('Choose a date and time.','Choisissez une date et une heure.'));
      if(!confirm(later?T('Schedule this email?','Planifier ce courriel?'):T('Send this email from your connected account?','Envoyer ce courriel depuis votre compte connecté?')))return;
      await save();
      await api('/drafts/'+draftId+'/send','POST',{revision,...(later?{sendAt:new Date(schedule.value).toISOString()}:{})});
      dismiss();
      try{if(options.onSent)await options.onSent();else await refreshRecord();}catch(error){(options.report||feedback)(error.message,true);}
    }
    if(typeof modal.showModal==='function')modal.showModal();else modal.setAttribute('open','');
    (subject.value?editor:subject).focus();
  }

  async function composeInline(host,options){
    const ref={id:options.id,direct:options.direct};
    const path=(ref.direct?'/contacts/':'/opportunities/')+ref.id+'/mail';
    const [account,record,existing]=await Promise.all([api('/status'),api(path),options.draftId?api('/drafts/'+options.draftId):null]);
    if(!host.isConnected)return;
    const content=el('div',host,{className:'crm-workspace crm-sales inline-composer'});
    const status=el('p',host,{className:'crm-sales-notice',role:'status'});
    const report=(text,error=false)=>{
      status.textContent=text;
      status.setAttribute('role',error?'alert':'status');
    };
    const reply=options.message?{mode:options.mode||'reply',message:options.message}:null;
    const launch=()=>composer(content,record,existing,reply,{ref,account,report,onSent:options.onSent});
    button(content,existing?T('Edit draft','Modifier le brouillon'):reply?T('Open reply','Ouvrir la réponse'):T('Compose email','Rédiger un courriel'),event=>act(event.currentTarget,launch,report),true);
    await launch();
  }

  function calendarPanel(host,items) {
    const top=el('div',host,{className:'crm-workspace-actions'});
    el('h4',top,{textContent:T('CRM meetings and reminders','Rencontres et rappels CRM')});
    const room=el('section',host,{className:'crm-workspace-editor'});
    const own=state.account.status==='connected'&&state.account.features.includes('calendar');
    button(top,T('New activity','Nouvelle activité'),()=>meeting(room),true);
    for(const item of items){
      const card=el('article',host,{className:'crm-workspace-item'});
      el('strong',card,{textContent:item.title});
      el('small',card,{textContent:[label(item.kind),human(item.startsAt),item.owner||'',item.localOnly?T('CRM only','CRM uniquement'):label(item.syncState),item.status==='cancelled'?label('cancelled'):''].filter(Boolean).join(' · ')});
      if(item.details)el('p',card,{textContent:item.details});
      const actions=el('div',card,{className:'crm-workspace-actions'});
      if(item.calendarUrl){
        const url=new URL(item.calendarUrl);
        if(['https://calendar.google.com','https://www.google.com'].includes(url.origin))
          el('a',actions,{href:url.href,target:'_blank',rel:'noopener noreferrer',textContent:T('Open Calendar event','Ouvrir l’événement Agenda')});
      }
      if((!own&&!item.localOnly)||!item.canEdit)continue;
      const path='/calendar/'+item.id;
      if(item.status!=='cancelled'){
        button(actions,T('Reschedule','Replanifier'),()=>meeting(room,item));
        button(actions,T('Cancel activity','Annuler l’activité'),event=>act(event.currentTarget,async()=>{
          if(!confirm(T('Cancel this CRM activity and its linked Calendar event?','Annuler cette activité CRM et son événement Agenda?')))return;
          await api(path+'/cancel','POST',{revision:item.revision});await refreshRecord();
        }));
      }
      if(!item.localOnly&&['attention','paused'].includes(item.syncState))button(actions,T('Retry sync','Réessayer la synchronisation'),event=>act(event.currentTarget,async()=>{
        await api(path+'/retry','POST',{revision:item.revision});await refreshRecord();
      }));
    }
    return room;
  }

  function meeting(host,item,day) {
    host.replaceChildren();
    const form=el('form',host,{className:'crm-workspace-form'});
    const grid=el('div',form,{className:'crm-workspace-formgrid'});
    const title=field(grid,T('Activity title','Titre de l’activité'),{value:item?.title||'',maxLength:180,required:true});
    const kind=controls(T('Type','Type'),['meeting','followup','reminder'].map(key=>[key,label(key)]),grid,item?.kind||'meeting');
    const start=field(grid,T('Start (local time)','Début (heure locale)'),{type:'datetime-local',value:day?day+'T09:00':dateLocal(item?.startsAt||Date.now()+5*60000),required:true});
    const end=field(grid,T('End (local time)','Fin (heure locale)'),{type:'datetime-local',value:day?day+'T09:30':dateLocal(item?.endsAt||Date.now()+35*60000),required:true});
    const reminder=field(grid,T('Reminder minutes','Minutes avant le rappel'),{type:'number',min:'0',max:'10080',value:item?.reminderMinutes??15});
    const details=field(form,T('Activity details','Détails de l’activité'),{rows:2,maxLength:3000,value:item?.details||''},'textarea');
    const canSync=state.account.status==='connected'&&state.account.features.includes('calendar');
    const sync=!item&&canSync?field(form,T('Sync to my Google Calendar','Synchroniser dans mon agenda Google'),{type:'checkbox',checked:true}):null;
    const save=el('button',form,{type:'submit',className:'btn btn-orange btn-sm',textContent:T('Save activity','Enregistrer l’activité')});
    form.onsubmit=event=>{event.preventDefault();act(save,async()=>{
      await api('/calendar/'+(item?.id||crypto.randomUUID()),'PUT',{opportunityId:state.ref.id,title:title.value,kind:kind.value,details:details.value,
        startsAt:new Date(start.value).toISOString(),endsAt:new Date(end.value).toISOString(),reminderMinutes:Number(reminder.value),
        revision:item?.revision||0,...(!item&&{sync:sync?.checked===true})});
      await refreshRecord();
    });};
  }

  async function mount(host,options={}) {
    state.epoch++;
    const mount=state.mount=(state.mount||0)+1;
    state.tab||='mail';
    state.ref=null;state.account=null;
    state.embedded=Boolean(options.id);
    state.notice=el('p',host,{className:'crm-sales-notice',role:'status'});
    const panel=el('div',host,{className:'crm-workspace crm-sales'});
    // Connection setup belongs exclusively to Settings > Google Workspace.
    state.profile=options.integration?el('section',panel,{className:'crm-workspace-profile'}):null;
    if(options.integration||options.id){
      state.select=null;
      state.detail=el('article',panel,{className:'crm-workspace-detail'});
      try{
        await status();
        if(mount!==state.mount||!panel.isConnected)return;
        if(options.id){
          state.tab=options.tab||'mail';
          state.intent=options;
          await open(options.id,options.direct);
        }
      }catch(error){feedback(error.message,true);}
      return;
    }
    const filter=el('form',panel,{className:'crm-workspace-actions'});
    const search=field(filter,T('Find an opportunity','Rechercher une opportunité'),{type:'search',maxLength:100});
    const select=controls(T('Opportunity','Opportunité'),[],filter);
    state.select=select;
    const go=el('button',filter,{type:'submit',className:'btn btn-ghost btn-sm',textContent:T('Find','Rechercher')});
    state.detail=el('article',panel,{className:'crm-workspace-detail'});
    filter.onsubmit=event=>{event.preventDefault();act(go,()=>find(search,select));};
    select.onchange=()=>{if(select.value)open(select.value).catch(error=>feedback(error.message,true));};
    try{await status();if(mount===state.mount&&panel.isConnected)await find(search,select);}catch(error){if(mount===state.mount)feedback(error.message,true);}
  }

  window.addEventListener('message',event=>{
    if(event.origin===location.origin&&event.data?.type==='ARTY_WORKSPACE_CHANGED'&&(state.profile?.isConnected||state.detail?.isConnected)){
      status().then(refreshRecord).catch(error=>feedback(error.message,true));
    }
  });
  window.ARTYWorkspace={ mount,composeInline,signatureSettings,reset:()=>{
    if(activeComposer){activeComposer.remove();activeComposer=null;}
    state.mount=(state.mount||0)+1;state.epoch++;state.account=null;state.ref=null;state.intent=null;
  },open:async (id,options={})=>{
    if(window.ARTYCRM.record)return window.ARTYCRM.record('mail',id,{tab:options.compose?'compose':options.schedule?'schedule':options.tab,thread:options.threadId});
    await window.ARTYCRM.section('workspace');
    state.tab=options.tab||'mail';
    state.intent=options;
    await open(id);
  } };
})();
