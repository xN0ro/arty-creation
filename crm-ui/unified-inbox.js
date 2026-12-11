'use strict';

(() => {
  const mail=salesPath+'/workspace';
  const phone=(path,method,body)=>window.ARTYPhone.channel(path,method,body);
  const tokens=()=>({sms:'SMS',email:T('Email','Courriel'),call:T('Call','Appel'),voicemail:T('Voicemail','Message vocal')});
  const stateText=()=>({
    received:T('Received','Reçu'),sent:T('Sent','Envoyé'),delivered:T('Delivered','Livré'),submitting:T('Submitting','En cours de remise'),
    uncertain:T('Delivery unconfirmed','Livraison non confirmée'),accepted:T('Accepted by provider','Accepté par le fournisseur'),
    undelivered:T('Undelivered','Non livré'),failed:T('Failed','Échec'),draft:T('Draft','Brouillon'),sending:T('Sending','Envoi en cours'),
    queued:T('Queued','En file d’attente'),completed:T('Completed','Terminé'),missed:T('Missed','Manqué'),ringing:T('Ringing','Sonnerie'),
    initiated:T('Started','Amorcé'),busy:T('Busy','Occupé'),'no-answer':T('No answer','Sans réponse'),canceled:T('Canceled','Annulé'),
  });
  const fmt=raw=>raw&&Number.isFinite(Date.parse(raw))?new Intl.DateTimeFormat(T('en-CA','fr-CA'),
    {day:'numeric',month:'short',hour:'numeric',minute:'2-digit'}).format(new Date(raw)):'';
  const initials=value=>String(value||'?').trim().split(/[\s@]+/).slice(0,2).map(part=>part[0]||'').join('').toUpperCase()||'?';
  const identity=row=>row.medium==='phone'?row.recordName||row.phone||T('Unknown number','Numéro inconnu'):
    row.contactName||row.subject||row.title||T('Email conversation','Conversation par courriel');
  const channelLabel=row=>row.medium==='phone'?(tokens()[row.kind]||tokens().call):tokens().email;
  function listTime(raw){
    const date=new Date(raw),now=new Date();
    if(!Number.isFinite(date.getTime()))return '';
    return new Intl.DateTimeFormat(T('en-CA','fr-CA'),date.toDateString()===now.toDateString()?
      {hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric'}).format(date);
  }
  function personAvatar(parent,name,channel){
    const avatar=element('span',parent,{class:'inbox-avatar','aria-hidden':'true'});
    element('span',avatar,{text:initials(name)});
    if(channel)icon(channel,avatar,'inbox-channel-icon');
    return avatar;
  }
  function issue(parent,error){element('p',parent,{class:'notice',text:error.message,role:'alert'});}
  function empty(parent,caption){element('p',parent,{text:caption,class:'empty'});}
  function recordQuery(textValue,kind='contact'){
    return api(salesPath+'/records?'+new URLSearchParams({kind,q:textValue})).then(({records})=>records.slice(0,18));
  }
  async function choose(parent,kinds,select){
    parent.replaceChildren();
    const form=element('form',parent,{class:'workspace-toolbar'});
    const search=field(form,T('Find a customer','Trouver un client'),{attrs:{type:'search',maxlength:'100'}});
    element('button',form,{type:'submit',class:'button',text:T('Search','Rechercher')});
    const list=element('div',parent,{class:'rows'});let epoch=0;
    async function load(){
      const version=++epoch;
      list.replaceChildren();
      try{
        const rows=(await Promise.all(kinds.map(kind=>recordQuery(search.value,kind)))).flat();
        if(version!==epoch||!list.isConnected)return;
        for(const row of rows)item(list,{title:row.name,subtitle:row.details.email||row.details.phone},()=>select(row),row.kind);
        if(!rows.length)empty(list,T('No customers found.','Aucun client trouvé.'));
      }catch(error){if(version===epoch)issue(list,error);}
    }
    form.onsubmit=event=>{event.preventDefault();void load();};
    search.focus();await load();
  }
  function paneHeader(host,label){
    const header=element('header',host,{class:'unified-pane-head'});
    element('h2',header,{text:label});
    return header;
  }
  async function mount(host,key,params){
    const layout=element('div',host,{class:'unified-inbox inbox-v5'});
    const mast=element('header',layout,{class:'inbox-mast'});
    element('h1',mast,{text:T('Inbox','Boîte de réception')});
    const mastActions=element('div',mast,{class:'inbox-mast-actions'});
    button(mastActions,T('Refresh','Actualiser'),()=>void load(true),{class:'button inbox-refresh'});
    button(mastActions,T('Communication settings','Paramètres des communications'),()=>navigate('integrations',true),{class:'inbox-icon',icon:'settings',iconOnly:true});
    button(mastActions,T('New message','Nouveau message'),()=>void selectNew(),{class:'button primary inbox-compose-button',icon:'add'});
    const rail=element('aside',layout,{class:'unified-list','aria-label':T('Conversations','Conversations')});
    const center=element('section',layout,{class:'unified-content','aria-label':T('Selected conversation','Conversation sélectionnée')});
    const context=element('aside',layout,{class:'unified-context',id:'inbox-customer-inspector','aria-label':T('Customer information','Informations client'),hidden:''});
    const channels=element('nav',rail,{class:'inbox-filters','aria-label':T('Communication channels','Canaux de communication')});
    const channelKeys=['inbox','inboxEmail','sms','calls'];
    for(const name of channelKeys){
      const route=routes.get(name);
      const label=name==='inbox'?T('All','Tout'):T(route.en,route.fr);
      const link=element('a',channels,{href:routeURL(name),text:label,'aria-current':name===key?'page':null});
      link.onclick=event=>{
        if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
        event.preventDefault();void navigate(name,true,null,{params:{q:input.value.trim()}});
      };
    }
    const folders=element('div',rail,{class:'inbox-folder-bar'});
    const folder=element('select',folders,{'aria-label':T('Mailbox folder','Dossier de messagerie')});
    for(const name of ['inbox','unread','drafts','scheduled','sent','inboxArchived','templates']){
      const route=routes.get(name);
      element('option',folder,{value:name,text:name==='inbox'?T('Inbox','Réception'):T(route.en,route.fr)});
    }
    folder.value=channelKeys.includes(key)?'inbox':key;
    folder.onchange=()=>void navigate(folder.value,true,null,{params:{q:input.value.trim()}});
    const count=element('span',folders,{class:'inbox-loaded-count','aria-live':'polite'});
    const search=element('form',rail,{class:'inbox-search'});
    icon('search',search);
    const input=element('input',search,{type:'search',maxlength:100,value:params.get('q')||'',
      placeholder:T('Search conversations','Rechercher une conversation'),'aria-label':T('Search conversations','Rechercher une conversation')});
    const rowsHost=element('div',rail,{class:'unified-rows'});
    const footer=element('div',rail,{class:'inbox-footer'});
    const connection=element('span',footer,{class:'inbox-connection',text:T('Checking connections…','Vérification des connexions…')});
    const fromMail=['inbox','inboxEmail','unread','inboxArchived'].includes(key);
    const fromPhone=['inbox','sms','calls','unread','inboxArchived'].includes(key);
    const outbox=['sent','drafts','scheduled'].includes(key);
    const states={mail:{page:1,more:fromMail||outbox},phone:{page:1,more:fromPhone}};
    let current,loadEpoch=0,selectEpoch=0,debounce,rows=new Map(),account={},composing=false,inspectorOpen=false;
    function syncSelection(){
      for(const node of rowsHost.querySelectorAll('[data-conversation]')){
        const selected=node.dataset.conversation===(current?current.medium+':'+current.id:'');
        if(selected)node.setAttribute('aria-current','true');
        else node.removeAttribute('aria-current');
        const row=rows.get(node.dataset.conversation);
        node.classList.toggle('is-unread',Boolean(row?.unread));
        if(!row?.unread)node.querySelector('.inbox-unread')?.remove();
      }
    }
    function toggleInspector(open){
      inspectorOpen=open;
      layout.classList.toggle('has-inspector',open);
      context.hidden=!open;
      center.querySelector('[data-inspector-toggle]')?.setAttribute('aria-expanded',String(open));
    }
    function inspectorControl(parent){
      const control=button(parent,T('Customer details','Détails du client'),()=>toggleInspector(!inspectorOpen),
        {class:'inbox-icon inspector-toggle',icon:'contact',iconOnly:true});
      control.setAttribute('aria-controls','inbox-customer-inspector');
      control.setAttribute('aria-expanded',String(inspectorOpen));
      control.dataset.inspectorToggle='';
      return control;
    }
    function back(clear=true){
      ++selectEpoch;
      if(clear){current=null;updateViewParams({conversation:'',medium:'',emailRecord:'',contactOnly:''});}
      composing=false;
      layout.classList.remove('has-conversation');
      toggleInspector(false);
      center.replaceChildren();
      context.replaceChildren();
      const welcome=element('div',center,{class:'inbox-welcome'});
      const mark=element('div',welcome,{class:'inbox-welcome-mark'});
      icon('inbox',mark);
      element('h2',welcome,{text:T('Your conversations','Vos conversations')});
      element('p',welcome,{text:T('Select a message to read or reply.','Sélectionnez un message pour le lire ou y répondre.')});
      syncSelection();
    }
    back(false);
    async function selectNew(){
      ++selectEpoch;
      current=null;composing=true;
      updateViewParams({conversation:'',medium:'',emailRecord:'',contactOnly:''});
      syncSelection();toggleInspector(false);
      layout.classList.add('has-conversation');
      center.replaceChildren();context.replaceChildren();
      const view=element('div',center,{class:'conversation-view compose-view'});
      const header=element('header',view,{class:'conversation-header'});
      button(header,T('Back to conversations','Retour aux conversations'),back,{class:'inbox-icon inbox-back',icon:'next',iconOnly:true});
      element('h2',header,{text:T('New message','Nouveau message')});
      inspectorControl(header);
      const modes=element('div',view,{class:'compose-modes'});
      const picker=element('div',view,{class:'inline-selection compose-selection'});
      let modeEpoch=0;
      async function mode(kind){
        const version=++modeEpoch;
        for(const control of modes.querySelectorAll('button'))control.setAttribute('aria-pressed',String(control.dataset.mode===kind));
        picker.replaceChildren();
        if(kind==='sms'&&!account.enabled){
          const box=element('div',picker,{class:'inbox-setup'});
          element('strong',box,{text:T('Business SMS is not connected','Les SMS professionnels ne sont pas connectés')});
          button(box,T('Open communication settings','Ouvrir les paramètres'),()=>navigate('integrations',true));
          return;
        }
        await choose(picker,kind==='sms'?['contact','lead']:['contact'],async rec=>{
          if(version!==modeEpoch||!picker.isConnected)return;
          if(kind==='sms'){
            try{await window.ARTYPhone.open(rec,'sms');}catch(error){issue(picker,error);}
            return;
          }
          picker.replaceChildren();
          await customer({recordId:rec.id,recordKind:'contact'});
          if(!picker.isConnected||version!==modeEpoch)return;
          try{await window.ARTYWorkspace.composeInline(picker,{id:rec.id,direct:true,onSent:()=>{
            picker.replaceChildren();element('p',picker,{class:'pill',text:T('Email queued.','Courriel en file d’attente.')});void load(true,true);
          }});}
          catch(error){issue(picker,error);}
        });
      }
      for(const [kind,label,glyph] of [['email',T('Email','Courriel'),'inbox'],['sms','SMS','sms']]){
        const control=button(modes,label,()=>void mode(kind),{class:'compose-mode',icon:glyph});
        control.dataset.mode=kind;
      }
      await mode('email');
    }
    async function load(reset=false,quiet=false){
      const version=++loadEpoch;
      if(reset){
        rows=new Map();
        states.mail={page:1,more:fromMail||outbox};
        states.phone={page:1,more:fromPhone};
        if(!quiet){rowsHost.replaceChildren();loading(rowsHost);}
      }
      const tasks=[];
      const q=input.value.trim(),unread=key==='unread'?'1':'0',archived=key==='inboxArchived'?'1':'0';
      if(states.mail.more||quiet){
        const query=new URLSearchParams({page:states.mail.page,unread,archived,view:key,q});
        if(fromMail||outbox)tasks.push(api(mail+(outbox?'/outbox?':'/inbox?')+query).then(result=>({kind:'mail',result})));
      }
      if(states.phone.more||quiet){
        const query=new URLSearchParams({page:states.phone.page,unread,archived,q,kind:key==='sms'?'sms':key==='calls'?'call':''});
        if(fromPhone)tasks.push(phone('/conversations?'+query).then(result=>({kind:'phone',result})));
      }
      const settled=await Promise.allSettled(tasks);
      if(version!==loadEpoch||!rowsHost.isConnected)return;
      rowsHost.replaceChildren();
      for(const info of settled){
        if(info.status==='rejected'){if(!quiet)issue(rowsHost,info.reason);continue;}
        const {kind,result}=info.value;
        states[kind].more=Boolean(result.more);states[kind].page++;
        const list=result.records||result.threads||result.messages||[];
        for(const row of list)rows.set(kind+':'+row.id,{...row,medium:kind});
      }
      const sorted=[...rows.values()].sort((a,b)=>(Date.parse(b.updatedAt||b.date)||0)-(Date.parse(a.updatedAt||a.date)||0));
      for(const row of sorted){
        const isPhone=row.medium==='phone',name=identity(row),glyph=isPhone?(row.kind==='sms'?'sms':'phone'):'inbox';
        const itemButton=button(rowsHost,name,()=>void select(row),{class:'inbox-entry',iconOnly:true});
        itemButton.dataset.conversation=row.medium+':'+row.id;
        itemButton.classList.toggle('is-unread',Boolean(row.unread));
        personAvatar(itemButton,name,glyph);
        const copy=element('span',itemButton,{class:'inbox-entry-copy'});
        element('strong',copy,{text:name});
        const subject=isPhone?(row.summary||row.phone||channelLabel(row)):row.subject||row.title||T('No subject','Sans objet');
        element('span',copy,{class:'inbox-entry-subject',text:subject});
        element('small',copy,{text:isPhone?channelLabel(row):row.snippet||row.summary||row.opportunityName||channelLabel(row)});
        const end=element('span',itemButton,{class:'inbox-entry-date'});
        element('time',end,{text:listTime(row.updatedAt||row.date)});
        if(row.unread)element('span',end,{class:'inbox-unread','aria-label':T('Unread','Non lu')});
      }
      text(count,rows.size?String(rows.size)+(states.mail.more||states.phone.more?'+':''):'');
      if(!rows.size){
        const blank=element('div',rowsHost,{class:'inbox-list-empty'});
        icon(key==='sms'?'sms':key==='calls'?'phone':'inbox',blank);
        element('strong',blank,{text:T('No conversations','Aucune conversation')});
        element('p',blank,{text:q?T('Try a different search.','Essayez une autre recherche.'):T('Messages will appear here.','Les messages apparaîtront ici.')});
      }
      if(states.mail.more||states.phone.more)button(rowsHost,T('Load more','Charger la suite'),()=>void load(),{class:'button more-messages'});
      syncSelection();
    }
    async function customer(row){
      context.replaceChildren();
      const head=paneHeader(context,T('Customer','Client'));
      button(head,T('Close customer details','Fermer les détails du client'),()=>toggleInspector(false),{class:'inbox-icon',icon:'close',iconOnly:true});
      const panel=element('div',context,{class:'unified-context-body'});
      const recordId=row.recordId||row.contactId||row.opportunityId;
      if(!recordId){
        if(row.medium!=='phone')return;
        element('strong',panel,{text:T('Unassigned number','Numéro non attribué')});
        element('p',panel,{text:row.phone});
        const actions=element('div',panel,{class:'actions'});
        button(actions,T('Create lead','Créer un prospect'),()=>window.ARTYRecord.create('lead',{phone:row.phone,onSaved:rec=>linkPhone(row,rec.id)}),
          {class:'button primary',icon:'add'});
        button(actions,T('Link customer','Associer un client'),()=>{
          const target=element('div',panel);
          void choose(target,['lead','contact'],rec=>void linkPhone(row,rec.id));
        },{icon:'contact'});
      }else{
        try{
          const person=await api(salesPath+'/records/'+recordId);
          if(!panel.isConnected)return;
          const summary=element('div',panel,{class:'inspector-person'});
          personAvatar(summary,person.name);
          element('strong',summary,{text:person.name});
          describe(panel,[[T('Email','Courriel'),person.details.email],[T('Phone','Téléphone'),person.details.phone||row.phone],
            [T('Owner','Responsable'),person.owner?.name],[T('Status','Statut'),person.stageLabel?T(person.stageLabel.en,person.stageLabel.fr):
              person.details.stage?window.ARTYSales.word(person.details.stage):'']]);
          const actions=element('div',panel,{class:'actions'});
          button(actions,T('Open record','Ouvrir le dossier'),()=>openRecordRoute(person.kind,person.id),{icon:'contact'});
          button(actions,T('Follow-up','Suivi'),()=>window.ARTYOperations.taskEditor({linked:person}),{icon:'tasks'});
          button(actions,T('Activity history','Historique des activités'),()=>openRecordRoute(person.kind,person.id,{tab:'activity'}),{icon:'calendar'});
          const recent=person.history?.slice(0,3)||[];
          if(recent.length){
            element('h3',panel,{text:T('Recent activity','Activité récente')});
            for(const event of recent)element('small',panel,{text:window.ARTYSales.word(event.action)+' · '+fmt(event.happened_at)});
          }
        }catch(error){if(panel.isConnected)issue(panel,error);}
      }
      if(row.medium==='phone'&&account.canAssign){
        const team=await api(salesPath+'/team').catch(()=>null);
        if(!team?.people||!panel.isConnected)return;
        const assign=field(panel,T('Assign conversation','Attribuer la conversation'),{tag:'select'});
        element('option',assign,{value:'',text:T('Select an employee','Sélectionner un employé')});
        for(const person of team.people)element('option',assign,{value:person.email,text:person.name});
        assign.onchange=async()=>{
          if(!assign.value)return;
          try{await phone('/conversations/'+row.id,'PATCH',{revision:row.revision,owner:assign.value});
            await load(true);await select({...row});}
          catch(error){issue(panel,error);}
        };
      }
    }
    async function linkPhone(row,recordId){
      try{await phone('/conversations/'+row.id,'PATCH',{revision:row.revision,recordId});
        await load(true);await select(row);}
      catch(error){issue(context,error);}
    }

    function stream(parent,messages,kind){
      const body=element('div',parent,{class:'conversation-stream '+(kind==='phone'?'phone-stream':'email-stream'),'aria-label':T('Conversation history','Historique de la conversation')});
      for(const entry of messages){
        const bubble=element('article',body,{class:'conversation-message '+(entry.direction==='outgoing'?'outgoing':'incoming')+(kind==='phone'?' phone-message':' email-message')+(kind==='phone'&&entry.kind!=='sms'?' call-message':'')});
        const header=element('header',bubble);
        element('strong',header,{text:kind==='phone'?tokens()[entry.kind]||tokens().call:
          (entry.headers?.from?.[0]||(entry.direction==='incoming'?T('Customer','Client'):T('Sent','Envoyé')))});
        element('time',header,{text:fmt(entry.date),datetime:entry.date});
        if(entry.body||entry.snippet)element('p',bubble,{text:entry.body||entry.snippet});
        if(kind==='mail'||kind==='email'){
          if(entry.quotedText){
            const quoted=element('details',bubble,{class:'email-quoted-history'});
            element('summary',quoted,{text:T('Show quoted history','Afficher l’historique cité')});
            element('p',quoted,{text:entry.quotedText});
          }
        }
        if(kind==='phone'){
          const duration=entry.duration?T(' · '+entry.duration+' sec',' · '+entry.duration+' s'):'';
          element('small',bubble,{text:(stateText()[entry.status]||entry.status)+duration});
          if(entry.playable&&!account.mock)element('audio',bubble,{controls:'',preload:'none',src:salesPath+'/phone/voicemail/'+entry.id});
        }else for(const file of entry.attachments||[]){
          const attachment=element('small',bubble,{class:'inbox-attachment'});
          const title=T('Open attachment in Gmail','Ouvrir la pièce jointe dans Gmail')+' · '+file.name;
          if(/^[a-z0-9_-]{1,200}$/i.test(entry.id||''))element('a',attachment,{text:title,
            href:'https://mail.google.com/mail/u/0/#all/'+encodeURIComponent(entry.id),target:'_blank',rel:'noopener noreferrer'});
          else text(attachment,title);
        }
      }
      if(!messages.length)empty(body,T('No messages yet.','Aucun message pour le moment.'));
      requestAnimationFrame(()=>{if(body.isConnected)body.scrollTop=body.scrollHeight;});
      return body;
    }

    async function phoneView(row,view,header){
      const detail=await phone('/conversations/'+row.id);
      if(!view.isConnected)return;
      text(header.querySelector('h2'),detail.recordName||detail.phone);
      await phone('/conversations/'+row.id+'/read','PUT',{}).then(()=>{row.unread=false;syncSelection();}).catch(()=>{});
      if(!view.isConnected)return;
      const actions=element('div',header,{class:'actions'});
      element('small',header.querySelector('.conversation-identity')||header,{class:'dim',text:[detail.phone,detail.businessNumber].filter(Boolean).join(' · ')});
      button(actions,detail.archived?T('Restore','Restaurer'):T('Archive','Archiver'),async()=>{
        try{
          await phone('/conversations/'+row.id,'PATCH',{revision:detail.revision,archived:!detail.archived});
          back();await load(true);
        }catch(error){issue(view,error);}
      },{class:'button'});
      const log=stream(view,detail.messages,'phone');
      let historyPage=1;
      const older=button(log,T('Earlier activity','Activités antérieures'),async()=>{
        try{const page=await phone('/conversations/'+row.id+'?messagesPage='+(++historyPage));
          const next=stream(view,page.messages,'phone');older.after(...next.children);next.remove();older.hidden=!page.older;
        }catch(error){issue(log,error);}
      },{class:'text-button'});
      older.hidden=!detail.older;log.prepend(older);
      const composer=element('section',view,{class:'phone-composer'});
      const note=element('p',composer,{class:'notice',role:'alert'});
      const call=button(actions,T('Call','Appeler'),()=>window.ARTYPhone.call(detail).catch(error=>text(note,error.message)),
        {class:'button',icon:'phone'});
      const refreshCall=()=>{call.disabled=!account.voice||!account.outbound||!detail.consent.call?.allowed||detail.archived;};
      refreshCall();
      if(detail.archived){await customer({...detail,medium:'phone'});return;}
      const form=element('form',composer,{class:'sms-reply-form'});
      const body=field(form,T('Reply by SMS','Répondre par SMS'),{tag:'textarea',attrs:{rows:2,maxlength:1300,required:'',placeholder:T('Write a message…','Écrire un message…')}});
      const send=element('button',form,{type:'submit',class:'button primary',text:T('Send SMS','Envoyer le SMS')});
      const smsHint=element('p',composer,{class:'dim',text:account.sms?T('Active SMS consent is required.','Un consentement SMS actif est requis.'):
        T('SMS sending is disabled.','L’envoi de SMS est désactivé.')});
      function refreshSms(){
        send.disabled=!account.sms||!detail.consent.sms?.allowed;
        smsHint.hidden=!send.disabled;
      }
      refreshSms();
      form.onsubmit=async event=>{
        event.preventDefault();send.disabled=true;text(note,'');
        try{
          await phone('/conversations/'+row.id+'/sms','POST',{id:crypto.randomUUID(),body:body.value});
          await select(row);await load(true,true);
        }catch(error){text(note,error.message);refreshSms();}
      };
      await customer({...detail,medium:'phone'});
      if(!view.isConnected)return;
      const recordPanel=context.querySelector('.unified-context-body');
      if(!recordPanel||!detail.ownerId)return;
      const policy=element('details',recordPanel,{class:'phone-consent'});
      element('summary',policy,{text:T('Communication consent','Consentement aux communications')});
      for(const kind of ['sms','call']){
        const consentLabel=element('p',policy);
        function showConsent(){
          text(consentLabel,tokens()[kind]+' · '+(detail.consent[kind]?.allowed?T('Allowed','Autorisé'):
            detail.consent[kind]?T('Withdrawn','Retiré'):T('Unknown','Inconnu')));
        }
        showConsent();
        const fieldset=element('form',policy,{class:'stack'});
        const proof=field(fieldset,T('Consent evidence','Preuve du consentement'),{attrs:{required:'',maxlength:400}});
        const grant=element('button',fieldset,{type:'submit',class:'button',text:T('Record consent','Consigner le consentement')});
        const withdraw=button(fieldset,T('Withdraw consent','Retirer le consentement'),()=>void save(false));
        async function save(allowed){
          if(!proof.reportValidity())return;
          grant.disabled=withdraw.disabled=true;
          try{
            detail.consent[kind]=await phone('/conversations/'+row.id+'/consent','PUT',{kind,allowed,evidence:proof.value});
            proof.value='';showConsent();refreshSms();refreshCall();
          }catch(error){issue(policy,error);}finally{grant.disabled=withdraw.disabled=false;}
        }
        fieldset.onsubmit=event=>{event.preventDefault();void save(true);};
      }
    }

    async function emailView(row,view,header){
      const source=row.opportunityId?'/opportunities/'+row.opportunityId:'/contacts/'+row.contactId;
      let data;
      if(outbox)data=await api(mail+'/drafts/'+row.id);
      else {
        data=await api(mail+source+'/threads/'+encodeURIComponent(row.id)+'/read','POST',{});
        row.unread=false;syncSelection();
      }
      if(!view.isConnected)return;
      const recordId=row.opportunityId||row.contactId, direct=!row.opportunityId;
      if(!outbox){
        button(header,row.archived?T('Restore','Restaurer'):T('Archive','Archiver'),async()=>{
          try{
            await api(mail+source+'/threads/'+encodeURIComponent(row.id)+'/archive','PUT',{archived:!row.archived});
            back();await load(true);
          }catch(error){issue(view,error);}
        },{class:'button'});
      }
      const list=outbox?[{direction:'outgoing',date:data.updatedAt,body:new DOMParser().parseFromString(data.content?.html||'','text/html').body.textContent}]:
        data.messages||[];
      stream(view,list,'email');
      const composer=element('div',view,{class:'inline-selection inbox-email-composer'});
      const anchor=[...list].reverse().find(entry=>entry.direction==='incoming'&&entry.headers?.messageId);
      const options={id:recordId,direct,onSent:()=>{
        composer.replaceChildren();
        element('p',composer,{class:'pill',text:T('Email queued.','Courriel en file d’attente.')});
      }};
      if(data.status==='draft'){
        await window.ARTYWorkspace.composeInline(composer,{...options,draftId:row.id});
      }else if(!outbox)button(composer,anchor?T('Reply','Répondre'):T('New email','Nouveau courriel'),async()=>{
        composer.replaceChildren();
        try{await window.ARTYWorkspace.composeInline(composer,{...options,message:anchor});}
        catch(error){issue(composer,error);}
      },{class:'button primary',icon:'inbox'});
      else if(data.status)element('p',composer,{class:'pill',text:stateText()[data.status]||data.status});
      if(view.isConnected)await customer(row);
    }

    async function select(row){
      const version=++selectEpoch;current=row;composing=false;
      syncSelection();
      layout.classList.add('has-conversation');
      center.replaceChildren();context.replaceChildren();
      const view=element('div',center,{class:'conversation-view'});
      const header=element('header',view,{class:'conversation-header'});
      button(header,T('Back to conversations','Retour aux conversations'),back,{class:'inbox-icon inbox-back',icon:'next',iconOnly:true});
      const name=identity(row);
      personAvatar(header,name,row.medium==='phone'?(row.kind==='sms'?'sms':'phone'):'inbox');
      const title=element('div',header,{class:'conversation-identity'});
      element('h2',title,{text:row.medium==='phone'?name:row.subject||row.title||T('Email','Courriel')});
      if(row.medium!=='phone')element('small',title,{text:row.contactName||tokens().email});
      inspectorControl(header);
      updateViewParams({conversation:row.id,medium:row.medium,
        emailRecord:row.medium==='mail'?(row.opportunityId||row.contactId):'',contactOnly:row.medium==='mail'&&!row.opportunityId?'1':''});
      const pending=loading(view);
      try{await (row.medium==='phone'?phoneView(row,view,header):emailView(row,view,header));}
      catch(error){if(version===selectEpoch&&view.isConnected)issue(view,error);}
      finally{pending.remove();}
    }

    if(key==='templates'){
      layout.classList.add('has-conversation');center.replaceChildren();
      element('p',center,{class:'dim',text:T('Manage your email templates in Settings.','Gérez vos modèles de courriel dans les paramètres.')});
      button(center,T('Email template settings','Paramètres des modèles de courriel'),()=>navigate('settingsTemplates',true),{class:'button primary'});
      return;
    }
    search.onsubmit=event=>{event.preventDefault();updateViewParams({q:input.value.trim()});void load(true);};
    input.oninput=()=>{window.clearTimeout(debounce);debounce=window.setTimeout(()=>search.requestSubmit(),180);};
    try{
      account=await window.ARTYPhone.status();
      text(connection,account.mock?T('Phone: test mode','Téléphone : mode test'):account.enabled?T('Business phone connected','Téléphone professionnel connecté'):T('Business phone not connected','Téléphone professionnel non connecté'));
      if(account.voice)button(footer,T('Receive calls','Recevoir des appels'),()=>window.ARTYPhone.receive().catch(error=>issue(footer,error)),
        {class:'text-button',icon:'phone'});
    }catch{ text(connection,T('Phone status unavailable','État du téléphone indisponible')); }
    await load(true);
    if(params.get('conversation')){
      const medium=params.get('medium');
      const id=params.get('conversation'),row=rows.get(medium+':'+id);
      if(row)await select(row);
      else if(medium==='phone'&&quoteIdRule.test(id))await select({medium,id});
      else if(medium==='mail'&&!outbox&&quoteIdRule.test(params.get('emailRecord')||'')&&/^[a-z0-9_-]{1,200}$/i.test(id))
        await select({medium,id,[params.get('contactOnly')==='1'?'contactId':'opportunityId']:params.get('emailRecord')});
    }
    const reloadPhone=()=>{if(host.isConnected&&fromPhone)void load(true,true);};
    window.addEventListener('arty-phone-updated',reloadPhone);
    function poll(){
      if(!host.isConnected){window.removeEventListener('arty-phone-updated',reloadPhone);return;}
      if(!current&&!composing&&!input.value)void load(true,true);
      window.setTimeout(poll,25000);
    }
    window.setTimeout(poll,25000);
  }
  window.ARTYInbox={mount};
})();
