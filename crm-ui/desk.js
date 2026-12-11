'use strict';

(() => {
  const names=()=>({
    customers:T('Website customers','Clients Web'),contact:T('Contacts','Contacts'),company:T('Companies','Entreprises'),
    lead:T('Leads','Prospects'),opportunity:T('Opportunities','Opportunités'),quotes:T('Quotes','Devis'),
    orders:T('Orders','Commandes'),events:T('Events','Événements'),support:T('Customer service','Service à la clientèle'),tasks:T('Tasks','Tâches'),pages:T('Workspaces','Espaces de travail'),
  });
  const recordPages={company:'companies',contact:'contacts',lead:'leads',opportunity:'opportunities'};
  const glyphs={customers:'contact',contact:'contact',company:'company',lead:'lead',opportunity:'opportunity',
    quotes:'quotes',orders:'orders',events:'calendar',support:'support',tasks:'tasks',pages:'overview',phone:'phone'};
  const captions=()=>({
    lead:T('New assigned lead','Nouveau prospect attribué'),reply:T('Customer replied','Réponse du client'),
    accepted:T('Quote accepted','Devis accepté'),paid:T('Verified payment received','Paiement vérifié reçu'),
    overdue:T('Overdue follow-up','Suivi en retard'),task:T('Task due','Tâche à faire'),meeting:T('Upcoming meeting','Rencontre à venir'),
    event:T('Event confirmed','Événement confirmé'),eventComplete:T('Event completed','Événement terminé'),
    service:T('Customer service request','Demande de service'),missedCall:T('Missed call','Appel manqué'),voicemail:T('Voicemail received','Message vocal reçu'),
  });
  function open(entry){
    if(entry.kind==='pages')return navigate(entry.id,true);
    if(entry.kind==='tasks')return navigate('tasks',true,null,{params:{task:entry.id,
      done:entry.completedAt?'1':'0',team:entry.assignee&&entry.assignee!==currentUser.email?'1':'0'}});
    if(entry.kind==='quotes')return openRecordRoute(entry.pipeline==='event'?'events':'quote',entry.id,{key:'quotes'});
    if(entry.kind==='mail'||entry.kind==='contactMail')return navigate('inbox',true,null,{params:{
      conversation:entry.thread,medium:'mail',emailRecord:entry.id,contactOnly:entry.kind==='contactMail'?'1':''}});
    if(entry.kind==='phone')return navigate('inbox',true,null,{params:{conversation:entry.id,medium:'phone'}});
    if(entry.kind==='meeting')return openRecordRoute('mail',entry.id,{key:'calendarAgenda',tab:'calendar'});
    if(recordPages[entry.kind])return openRecordRoute(entry.kind,entry.id,{key:recordPages[entry.kind]});
    return openRecordRoute(entry.kind,entry.id,{key:entry.kind});
  }
  const abort=(signal)=>({signal});
  const request=async(url,signal)=>{
    const response=await artyFetch(url,abort(signal));
    if(!response.ok)throw new Error(response.status);
    return response.json();
  };
  const fold=value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase();
  function highlight(node,value,term){
    const source=String(value||'');
    const needle=fold(term);
    const position=fold(source).indexOf(needle);
    if(!needle||position<0){text(node,source);return;}
    node.append(document.createTextNode(source.slice(0,position)));
    element('mark',node,{text:source.slice(position,position+needle.length)});
    node.append(document.createTextNode(source.slice(position+needle.length)));
  }

  function mount(start,actions){
    const wrapper=element('div',start,{class:'desk-search'});
    const bar=element('div',wrapper,{class:'desk-search-control'});
    icon('search',bar);
    const input=element('input',bar,{type:'search',maxlength:100,autocomplete:'off',role:'combobox',
      placeholder:T('Search Arty CRM','Rechercher dans Arty CRM'),'aria-label':T('Search workspace','Rechercher dans le CRM'),
      'aria-expanded':'false','aria-controls':'desk-results','aria-autocomplete':'list'});
    element('kbd',bar,{class:'search-key',text:/Mac/i.test(navigator.platform)?'⌘ K':'Ctrl K'});
    const dropdown=element('div',wrapper,{class:'desk-popover search-results',id:'desk-results',role:'listbox',hidden:''});
    const alertWrapper=element('div',actions,{class:'alert-anchor'});
    const bell=button(alertWrapper,T('Notifications','Notifications'),()=>toggleAlerts(),{class:'icon-btn alert-bell',icon:'bell',iconOnly:true});
    bell.setAttribute('aria-expanded','false');
    bell.setAttribute('aria-controls','desk-alerts');
    const badge=element('span',bell,{class:'alert-count','aria-hidden':'true',hidden:''});
    const alerts=element('section',alertWrapper,{class:'desk-popover alert-popover',id:'desk-alerts',
      'aria-label':T('Notifications','Notifications'),hidden:''});
    let timer,searchController,sequence=0,options=[],selected=-1,alertSequence=0;
    const lifetime=new AbortController();
    function hideSearch(){
      window.clearTimeout(timer);
      searchController?.abort();
      sequence++;
      dropdown.hidden=true;
      input.setAttribute('aria-expanded','false');
      input.removeAttribute('aria-activedescendant');
    }
    function hideAlerts(){alerts.hidden=true;bell.setAttribute('aria-expanded','false');}
    function activate(index){
      if(!options.length)return;
      selected=(index+options.length)%options.length;
      for(const [n,option] of options.entries())option.node.setAttribute('aria-selected',String(n===selected));
      input.setAttribute('aria-activedescendant',options[selected].node.id);
      options[selected].node.scrollIntoView({block:'nearest'});
    }
    function results(groups,term){
      dropdown.replaceChildren();
      selected=-1;options=[];
      input.removeAttribute('aria-activedescendant');
      for(const [kind,items] of groups){
        if(!items.length)continue;
        const category=element('div',dropdown,{class:'search-group',role:'group','aria-label':names()[kind]});
        element('div',category,{class:'search-category','aria-hidden':'true',text:names()[kind]});
        for(const entry of items){
          const row=element('div',category,{id:'desk-result-'+options.length,class:'desk-result',role:'option','aria-selected':'false'});
          icon(glyphs[kind],row);
          const label=element('span',row);
          highlight(element('strong',label),entry.title||entry.name,term);
          if(entry.subtitle)highlight(element('small',label),entry.subtitle,term);
          const action=()=>{hideSearch();input.value='';void open({...entry,kind});};
          row.onmousedown=event=>event.preventDefault();
          row.onclick=action;
          options.push({node:row,action});
        }
      }
    }
    const showSearch=()=>{
      hideAlerts();
      dropdown.hidden=false;
      input.setAttribute('aria-expanded','true');
      const term=input.value.trim();
      const local=Object.entries(workspaces).flatMap(([,meta])=>{
        const tab=meta[3].find(([,key])=>canOpen(key));
        const title=T(meta[1],meta[2]);
        return tab&&(!term||fold(title).includes(fold(term)))?[{id:tab[1],title}]:[];
      });
      results([['pages',local]],term);
      window.clearTimeout(timer);
      searchController?.abort();
      const epoch=++sequence;
      if(term.length<1)return;
      timer=window.setTimeout(async()=>{
        const controller=new AbortController();
        searchController=controller;
        const q=encodeURIComponent(term),signal=controller.signal;
        const sources=[];
        for(const kind of ['customers','orders','events','support'].filter(canOpen))sources.push(request('/api/crm/website/'+kind+'?q='+q,signal)
          .then(list=>[kind,list.slice(0,4).map(row=>({...row,title:kind==='customers'?row.name:row.title||row.id,subtitle:kind==='customers'?row.title:row.name}))]));
        if(allowed('leads')){
          for(const kind of Object.keys(recordPages))sources.push(request(salesPath+'/records?kind='+kind+'&q='+q,signal)
            .then(data=>[kind,data.records.slice(0,4).map(row=>({...row,subtitle:row.details?.email||row.owner?.name}))]));
          sources.push(request(salesPath+'/tasks?team=1&completed=all&q='+q,signal)
            .then(rows=>['tasks',rows.slice(0,4).map(row=>({...row,subtitle:row.record?.name}))]));
        }
        if(canOpen('quotes'))sources.push(window.ARTYViews.quoteData(term,signal).then(rows=>['quotes',rows.slice(0,4).map(row=>({...row,subtitle:row.customer}))]));
        const settled=await Promise.allSettled(sources);
        if(sequence!==epoch||dropdown.hidden)return;
        const groups=settled.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
        results([...groups,['pages',local]],term);
        if(!options.length)element('p',dropdown,{class:'empty',text:settled.some(row=>row.status==='rejected')?
          T('Some results are temporarily unavailable.','Certains résultats sont indisponibles temporairement.'):
          T('No matching records.','Aucun dossier trouvé.')});
      },180);
    };
    input.onfocus=showSearch;
    input.oninput=showSearch;
    input.onkeydown=event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();hideSearch();return;}
      if(event.key==='Tab'){hideSearch();return;}
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault();
        if(dropdown.hidden)showSearch();
        activate(selected===-1&&event.key==='ArrowUp'?options.length-1:selected+(event.key==='ArrowDown'?1:-1));
      }
      if(event.key==='Enter'&&!dropdown.hidden&&options.length){
        event.preventDefault();options[selected<0?0:selected].action();
      }
    };

    async function refreshAlerts(){
      const epoch=++alertSequence;
      let feed;
      try{feed=await api('/api/crm/alerts');}
      catch(error){
        if(bell.isConnected&&epoch===alertSequence&&!alerts.hidden){
          alerts.replaceChildren();
          element('p',alerts,{class:'empty',text:T('Notifications are temporarily unavailable.','Les notifications sont temporairement indisponibles.')});
        }
        return;
      }
      if(!bell.isConnected||epoch!==alertSequence)return;
      const receipts=new Set(feed?.read||[]);
      const rows=feed?.items||[];
      const unread=rows.filter(row=>!receipts.has(row.key));
      badge.hidden=!unread.length;
      text(badge,unread.length);
      bell.setAttribute('aria-label',unread.length?T('Notifications, '+unread.length+' unread','Notifications, '+unread.length+' non lues'):T('Notifications','Notifications'));
      if(alerts.hidden)return;
      alerts.replaceChildren();
      const head=element('header',alerts,{class:'alert-header'});
      element('h2',head,{text:T('Notifications','Notifications')});
      const status=element('p',alerts,{class:'notice',role:'alert'});
      async function mark(keys){
        if(!keys.length)return true;
        try{
          await api('/api/crm/alerts/read','PUT',{keys});
          try{localStorage.setItem('arty-crm-alerts-changed',String(Date.now()));}catch{}
          return true;
        }
        catch(error){text(status,error.message);return false;}
      }
      const all=button(head,T('Mark all as read','Tout marquer comme lu'),async()=>{if(await mark(unread.map(row=>row.key)))void refreshAlerts();},{class:'text-button'});
      all.disabled=!unread.length;
      const list=element('div',alerts,{class:'alert-list'});
      for(const row of rows){
        const read=receipts.has(row.key);
        const line=element('article',list,{class:'alert-row'+(read?'':' unread')});
        const link=element('button',line,{type:'button',class:'alert-link'});
        icon(glyphs[row.kind]||'bell',link);
        const copy=element('span',link);
        element('strong',copy,{text:captions()[row.type]||row.title});
        element('small',copy,{text:row.title});
        element('time',copy,{datetime:row.at,text:new Intl.DateTimeFormat(T('en-CA','fr-CA'),{dateStyle:'medium',timeStyle:'short'}).format(new Date(row.at))});
        link.onclick=async()=>{if(!read)await mark([row.key]);hideAlerts();void open(row);void refreshAlerts();};
        if(!read)button(line,T('Mark as read','Marquer comme lu'),async event=>{
          const control=event.currentTarget;control.disabled=true;
          if(await mark([row.key]))void refreshAlerts();else control.disabled=false;
        },{class:'icon-btn read-alert',iconOnly:true});
      }
      if(!rows.length)element('p',list,{class:'empty',text:feed.partial?
        T('Notifications are temporarily unavailable.','Les notifications sont temporairement indisponibles.'):
        T('You’re up to date.','Vous êtes à jour.')});
    }
    function toggleAlerts(){
      if(!alerts.hidden){hideAlerts();return;}
      hideSearch();alerts.hidden=false;bell.setAttribute('aria-expanded','true');
      if(!alerts.children.length)loading(alerts);
      void refreshAlerts();
    }
    document.addEventListener('pointerdown',event=>{
      if(!wrapper.contains(event.target))hideSearch();
      if(!alertWrapper.contains(event.target))hideAlerts();
    },{signal:lifetime.signal});
    alertWrapper.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.stopPropagation();hideAlerts();bell.focus();}
    });
    window.addEventListener('focus',()=>void refreshAlerts(),{signal:lifetime.signal});
    window.addEventListener('storage',event=>{if(event.key==='arty-crm-alerts-changed')void refreshAlerts();},{signal:lifetime.signal});
    const interval=window.setInterval(()=>void refreshAlerts(),45000);
    void refreshAlerts();
    return {
      search(){input.focus();if(dropdown.hidden)showSearch();},
      close(){hideSearch();hideAlerts();},
      destroy(){hideSearch();hideAlerts();lifetime.abort();window.clearInterval(interval);},
    };
  }

  async function home(host){
    const pending=loading(host);
    const sales=allowed('leads');
    const quoteResults=state=>{
      const options=new URLSearchParams({status:state,includeEvents:'1'});
      return sales?api(salesPath+'/quote-directory?'+options):
        canOpen('events')?api('/api/crm/website/events?quotes=1&page=1&'+options):null;
    };
    const [website,daily,assigned,report,acceptance,payment]=await Promise.all([
      api('/api/crm/overview'),sales?api(salesPath+'/overview').catch(()=>null):null,
      sales?api(salesPath+'/tasks').catch(()=>[]):[],
      sales&&allowed('crm_dashboard')?api(salesPath+'/reports').catch(()=>null):null,
      Promise.resolve(quoteResults('issued')).catch(()=>null),Promise.resolve(quoteResults('pending')).catch(()=>null),
    ]);
    pending.remove();
    if(!host.isConnected)return;
    element('p',host,{class:'home-greeting',text:T('Welcome, ','Bienvenue, ')+(currentUser.name||currentUser.email).split(' ')[0]});
    if(report){
      const metrics=element('div',host,{class:'daily-stats sheet'});
      const finance=[
        [T('Sales this month','Ventes ce mois-ci'),report.payment&&money(report.payment.netCents/100),'reports'],
        [T('Active pipeline value','Valeur de la filière active'),money(report.totals.forecastCents/100),'pipelines'],
        [T('Sales target progress','Progression de l’objectif'),report.targetCents>0&&report.payment?
          new Intl.NumberFormat(T('en-CA','fr-CA'),{style:'percent',maximumFractionDigits:0}).format(report.payment.netCents/report.targetCents):null,'reports'],
      ];
      for(const [caption,value,key] of finance){
        if(!canOpen(key)||!value)continue;
        const link=element('a',metrics,{href:routeURL(key),text:caption});
        element('strong',link,{text:value});
      }
    }
    const grid=element('div',host,{class:'daily-grid'});
    const left=element('div',grid,{class:'column'}),right=element('div',grid,{class:'column'});
    const now=website.date;
    const near=assigned.filter(row=>row.dueOn<=now).map(row=>({...row,kind:'tasks',date:row.dueOn,subtitle:row.record?.name}));
    const covered=new Set(near.filter(row=>row.record).map(row=>row.record.id+':'+row.date));
    const salesFollowups=(daily?.tasks||[]).filter(row=>row.date<=now&&!covered.has(row.id+':'+row.date))
      .map(row=>({...row,title:row.title||row.name,subtitle:row.name}));
    const legacy=(rows)=>rows.map(row=>({...row,title:row.name||row.title,legacy:true}));
    const followups=[...near,...salesFollowups,...legacy(website.today||[]),...legacy(website.overdue||[])];
    const action=row=>row.legacy?openLegacy(row):open(row);
    links(left,T('Today’s priorities','Priorités du jour'),'tasks',followups.filter(row=>row.date===now).slice(0,8),action);
    links(left,T('Overdue follow-ups','Suivis en retard'),'day',followups.filter(row=>row.date<now).slice(0,8),action,
      {map:row=>({...row,badge:date(row.date),overdue:true})});
    if(sales)links(left,T('Awaiting customer response','En attente d’une réponse client'),'inbox',daily?.waiting||[],open);
    const schedule=element('div',right);
    const meetings=(daily?.agenda||[]).slice(0,5).map(row=>({...row,entry:row.opportunityId?
      {kind:'meeting',id:row.opportunityId}:{kind:'pages',id:'calendarAgenda'},subtitle:row.name}));
    const eventRows=(website.events||[]).slice(0,5).map(row=>({...row,entry:{kind:'events',id:row.id},subtitle:row.name}));
    function appointments(cloud=[]){
      schedule.replaceChildren();
      const rows=[...meetings,...eventRows,...cloud].sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)).slice(0,7);
      links(schedule,T('Upcoming appointments','Rendez-vous à venir'),'calendar',rows,row=>open(row.entry));
    }
    appointments();
    if(sales){
      const today=new Date(now+'T12:00:00Z');today.setUTCDate(today.getUTCDate()+7);
      const filters=new URLSearchParams({start:now,end:today.toISOString().slice(0,10),tz:Intl.DateTimeFormat().resolvedOptions().timeZone});
      void api(salesPath+'/workspace/google-calendar/range?'+filters).then(result=>{
        if(!schedule.isConnected)return;
        appointments(result.events.filter(row=>!row.linkedId).map(row=>({...row,subtitle:'Google Calendar',entry:{kind:'pages',id:'calendarAgenda'}})));
      }).catch(()=>{});
    }
    const awaiting=(source,title,caption)=>links(right,title,'quotes',(source?.records||[]).slice(0,5),
      row=>open({...row,kind:'quotes'}),{empty:caption,map:row=>({...row,subtitle:row.customer})});
    if(canOpen('quotes')){
      awaiting(acceptance,T('Quotes awaiting acceptance','Devis en attente d’acceptation'),T('Nothing awaiting a decision.','Aucune décision en attente.'));
      awaiting(payment,T('Quotes awaiting payment','Devis en attente de paiement'),T('No payments pending.','Aucun paiement en attente.'));
    }
  }

  window.ARTYDesk={mount,open,home};
})();
