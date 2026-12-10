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
    const layout=element('div',host,{class:'unified-inbox sheet'});
    const rail=element('aside',layout,{class:'unified-list','aria-label':T('Conversations','Conversations')});
    const center=element('section',layout,{class:'unified-content','aria-label':T('Selected conversation','Conversation sélectionnée')});
    const context=element('aside',layout,{class:'unified-context','aria-label':T('Customer information','Informations client')});
    const heading=paneHeader(rail,T('Inbox','Boîte de réception'));
    const newMessage=button(heading,T('New email','Nouveau courriel'),()=>void selectNew(),{class:'icon-btn',icon:'add',iconOnly:true});
    newMessage.setAttribute('title',T('New email','Nouveau courriel'));
    const filters=element('nav',rail,{class:'inbox-filters','aria-label':T('Communication filters','Filtres de communication')});
    const filterKeys=['inbox','inboxEmail','sms','calls','unread','drafts','scheduled','sent','inboxArchived','templates'];
    for(const name of filterKeys){
      const route=routes.get(name);
      const label=name==='inbox'?T('All','Tout'):T(route.en,route.fr);
      const link=element('a',filters,{href:routeURL(name),text:label,'aria-current':name===key?'page':null});
      link.onclick=event=>{
        if(event.ctrlKey||event.metaKey||event.shiftKey)return;
        event.preventDefault();void navigate(name,true,null,{params:{q:input.value.trim()}});
      };
    }
    const search=element('form',rail,{class:'inbox-search'});
    icon('search',search);
    const input=element('input',search,{type:'search',maxlength:100,value:params.get('q')||'',
      placeholder:T('Search conversations','Rechercher une conversation'),'aria-label':T('Search conversations','Rechercher une conversation')});
    const rowsHost=element('div',rail,{class:'unified-rows'});
    const footer=element('div',rail,{class:'inbox-footer'});
    button(footer,T('Integrations','Intégrations'),()=>navigate('integrations',true),{class:'text-button',icon:'settings'});
    const fromMail=['inbox','inboxEmail','unread','inboxArchived'].includes(key);
    const fromPhone=['inbox','sms','calls','unread','inboxArchived'].includes(key);
    const outbox=['sent','drafts','scheduled'].includes(key);
    const states={mail:{page:1,more:fromMail||outbox},phone:{page:1,more:fromPhone}};
    let current,loadEpoch=0,selectEpoch=0,debounce,rows=new Map(),account={};
    function back(clear=true){
      if(clear){current=null;updateViewParams({conversation:'',medium:'',emailRecord:'',contactOnly:''});}
      layout.classList.remove('has-conversation');
      center.replaceChildren();
      context.replaceChildren();
      empty(center,T('Select a conversation','Sélectionnez une conversation'));
    }
    back(false);
    async function selectNew(){
      layout.classList.add('has-conversation');
      center.replaceChildren();context.replaceChildren();
      paneHeader(center,T('New email','Nouveau courriel'));
      button(center,T('Conversations','Conversations'),back,{class:'button inbox-back'});
      const picker=element('div',center,{class:'inline-selection'});
      await choose(picker,['contact'],async rec=>{
        picker.replaceChildren();
        await customer({recordId:rec.id,recordKind:'contact'});
        try{await window.ARTYWorkspace.composeInline(picker,{id:rec.id,direct:true,onSent:()=>empty(picker,T('Email queued.','Courriel en file d’attente.'))});}
        catch(error){issue(picker,error);}
      });
    }
    async function load(reset=false,quiet=false){
      const version=++loadEpoch;
      if(reset){
        rows=new Map();
        states.mail={page:1,more:fromMail||outbox};
        states.phone={page:1,more:fromPhone};
        rowsHost.replaceChildren();
        if(!quiet)loading(rowsHost);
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
      for(const row of [...rows.values()].sort((a,b)=>Date.parse(b.updatedAt||b.date)-Date.parse(a.updatedAt||a.date))){
        const isPhone=row.medium==='phone';
        const caption=isPhone?row.recordName||row.phone:row.subject||row.title||T('No subject','Sans objet');
        const itemButton=button(rowsHost,caption,()=>void select(row),{class:'inbox-entry',icon:isPhone?(row.kind==='sms'?'sms':'phone'):'inbox',iconOnly:true});
        const copy=element('span',itemButton,{class:'inbox-entry-copy'});
        element('strong',copy,{text:caption});
        element('small',copy,{text:isPhone?(row.summary||[tokens()[row.kind],row.phone].filter(Boolean).join(' · ')):
          [row.contactName,row.opportunityName].filter(Boolean).join(' · ')});
        const end=element('span',itemButton,{class:'inbox-entry-date'});
        element('time',end,{text:fmt(row.updatedAt||row.date)});
        if(row.unread)element('span',end,{class:'inbox-unread','aria-label':T('Unread','Non lu')});
        if(current?.id===row.id&&current?.medium===row.medium)itemButton.setAttribute('aria-current','true');
      }
      if(!rows.size)empty(rowsHost,T('No conversations in this view.','Aucune conversation dans cette vue.'));
      if(states.mail.more||states.phone.more)button(rowsHost,T('Load more','Charger la suite'),()=>void load(),{class:'button more-messages'});
    }
    async function customer(row){
      context.replaceChildren();paneHeader(context,T('Customer','Client'));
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
          element('strong',panel,{text:person.name});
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
      const body=element('div',parent,{class:'conversation-stream','aria-label':T('Conversation history','Historique de la conversation')});
      for(const entry of messages){
        const bubble=element('article',body,{class:'conversation-message '+entry.direction});
        const header=element('header',bubble);
        element('strong',header,{text:kind==='phone'?tokens()[entry.kind]||tokens().call:
          (entry.headers?.from?.[0]||(entry.direction==='incoming'?T('Customer','Client'):T('Sent','Envoyé')))});
        element('time',header,{text:fmt(entry.date),datetime:entry.date});
        if(entry.body||entry.snippet)element('p',bubble,{text:entry.body||entry.snippet});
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
      return body;
    }

    async function phoneView(row,view,header){
      const detail=await phone('/conversations/'+row.id);
      if(!view.isConnected)return;
      text(header.querySelector('h2'),detail.recordName||detail.phone);
      await phone('/conversations/'+row.id+'/read','PUT',{}).catch(()=>{});
      const actions=element('div',header,{class:'actions'});
      element('small',header,{class:'dim',text:detail.phone+' · '+detail.businessNumber});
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
          const next=stream(view,page.messages,'phone');log.prepend(...next.children);next.remove();older.hidden=!page.older;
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
      const form=element('form',composer,{class:'workspace-toolbar'});
      const body=field(form,T('Reply by SMS','Répondre par SMS'),{tag:'textarea',attrs:{rows:2,maxlength:1300,required:''}});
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
        row.unread=false;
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
      const composer=element('div',view,{class:'inline-selection'});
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
      await customer(row);
    }

    async function select(row){
      const version=++selectEpoch;current=row;
      layout.classList.add('has-conversation');
      center.replaceChildren();context.replaceChildren();
      const view=element('div',center,{class:'conversation-view'});
      const header=element('header',view,{class:'conversation-header'});
      button(header,T('Back to conversations','Retour aux conversations'),back,{class:'button inbox-back'});
      const title=row.medium==='phone'?row.recordName||row.phone||T('Business phone','Téléphone professionnel'):
        row.subject||row.title||T('Email','Courriel');
      element('h2',header,{text:title});
      updateViewParams({conversation:row.id,medium:row.medium,
        emailRecord:row.medium==='mail'?(row.opportunityId||row.contactId):'',contactOnly:row.medium==='mail'&&!row.opportunityId?'1':''});
      try{await (row.medium==='phone'?phoneView(row,view,header):emailView(row,view,header));}
      catch(error){if(version===selectEpoch&&view.isConnected)issue(view,error);}
    }

    if(key==='templates'){
      layout.classList.add('has-conversation');center.replaceChildren();
      button(center,T('Back to conversations','Retour aux conversations'),()=>navigate('inbox',true),{class:'button inbox-back'});
      await window.ARTYViews.templates(center);return;
    }
    search.onsubmit=event=>{event.preventDefault();updateViewParams({q:input.value.trim()});void load(true);};
    input.oninput=()=>{window.clearTimeout(debounce);debounce=window.setTimeout(()=>search.requestSubmit(),180);};
    try{
      account=await window.ARTYPhone.status();
      if(account.voice)button(footer,T('Receive calls','Recevoir des appels'),()=>window.ARTYPhone.receive().catch(error=>issue(footer,error)),
        {class:'text-button',icon:'phone'});
    }catch{}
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
      if(!current&&!input.value)void load(true,true);
      window.setTimeout(poll,25000);
    }
    window.setTimeout(poll,25000);
  }
  window.ARTYInbox={mount};
})();
