'use strict';

(() => {
  const base=salesPath+'/workspace';
  const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone||'America/Toronto';
  const dayKey=value=>value.toISOString().slice(0,10);
  const label=(value,options)=>new Intl.DateTimeFormat(T('en-CA','fr-CA'),{timeZone:'UTC',...options}).format(value);
  const kindNames=()=>({meeting:T('CRM meeting','Rencontre CRM'),followup:T('Follow-up','Suivi'),reminder:T('Reminder','Rappel'),
    task:T('CRM task','Tâche CRM'),event:T('Arty event','Événement Arty'),google:'Google Calendar'});
  const stateNames=()=>({synced:T('Synced','Synchronisé'),pending:T('Sync pending','Synchronisation en attente'),
    attention:T('Needs attention','À vérifier'),paused:T('CRM only','CRM uniquement')});
  const add=(value,n)=>new Date(value.getTime()+n*86400000);
  const first=value=>add(value,-((value.getUTCDay()+6)%7));
  function dateKey(raw){
    if(/^\d{4}-\d{2}-\d{2}$/.test(raw||'')&&Number.isFinite(Date.parse(raw)))return new Date(raw+'T12:00:00Z');
    const now=new Date();
    return new Date(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate(),12));
  }
  function localIso(value){
    const d=new Date(value);
    if(!Number.isFinite(+d))throw new Error(T('Choose a valid date and time.','Choisissez une date et une heure valides.'));
    return d.toISOString();
  }
  function localInput(value){
    const d=new Date(value);
    return Number.isFinite(+d)?new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16):'';
  }
  function localDay(value){
    if(/^\d{4}-\d{2}-\d{2}$/.test(value||''))return value;
    return localInput(value).slice(0,10);
  }
  const hours=Array.from({length:24},(_,index)=>index);
  const time=(hour,minutes=0)=>String(hour).padStart(2,'0')+':'+String(minutes).padStart(2,'0');
  function options(control,items,wanted){
    control.replaceChildren();
    for(const [value,name] of items)element('option',control,{value,text:name});
    control.value=items.some(([value])=>value===wanted)?wanted:items[0]?.[0]||'';
  }
  const notice=parent=>element('p',parent,{class:'notice',role:'alert'});
  const rangeUrl=(suffix,query)=>base+'/google-calendar/'+suffix+(query?'?'+new URLSearchParams(query):'');

  async function mount(host,key,params){
    const hasSales=allowed('leads'), board=element('div',host,{class:'calendar-desk'});
    const toolbar=element('div',board,{class:'workspace-toolbar calendar-toolbar'});
    const period=element('h2',toolbar);
    const nav=element('div',toolbar,{class:'actions'});
    let selected=dateKey(params.get('date')),seq=0,dragged=null,calendarAccount={status:'disconnected',calendars:[]};
    let calendarId=params.get('google')||'primary',filter=params.get('filter')||'',employee=params.get('owner')||'all';
    button(nav,T('Previous period','Période précédente'),()=>advance(-1),{class:'button calendar-previous',icon:'next',iconOnly:true});
    button(nav,T('Today','Aujourd’hui'),()=>{selected=dateKey();refreshQuery();});
    button(nav,T('Next period','Période suivante'),()=>advance(1),{class:'button',icon:'next',iconOnly:true});
    const google=hasSales?field(toolbar,T('Google calendar','Calendrier Google'),{tag:'select'}):null;
    const type=field(toolbar,T('Category','Catégorie'),{tag:'select'});
    options(type,[['',T('All categories','Toutes les catégories')],...Object.entries(kindNames())],filter);
    type.onchange=()=>{filter=type.value;refreshQuery();};
    const assignee=hasSales?field(toolbar,T('CRM staff member','Membre du personnel CRM'),{tag:'select'}):null;
    if(google){
      options(google,[['primary','Google Calendar']],calendarId);
      google.onchange=()=>{calendarId=google.value;refreshQuery();};
    }
    if(assignee){
      options(assignee,[['all',T('All accessible staff','Toute l’équipe accessible')],['mine',T('My schedule','Mon horaire')]],employee);
      assignee.onchange=()=>{employee=assignee.value;refreshQuery();};
      void api(salesPath+'/team').then(data=>{
        if(!assignee.isConnected)return;
        options(assignee,[['all',T('All accessible staff','Toute l’équipe accessible')],['mine',T('My schedule','Mon horaire')],...data.people.filter(row=>row.email!==currentUser.email)
          .map(row=>[row.email,row.name])],employee);
      }).catch(()=>{});
    }
    if(hasSales)button(toolbar,T('Schedule activity','Planifier une activité'),()=>form(null,dayKey(selected)+'T09:00'),
      {class:'button primary',icon:'add'});
    const accountLine=element('div',board,{class:'calendar-connection actions'});
    const warning=notice(board);
    const frame=element('div',board,{class:'calendar-area'});
    const isMonth=key==='calendarMonth',isAgenda=key==='calendarAgenda',isWeek=key==='calendarWeek';
    const moveQuery=()=>({date:dayKey(selected),filter,google:calendarId==='primary'?'':calendarId,owner:employee});
    function refreshQuery(){updateViewParams(moveQuery());void load();}
    function advance(delta){
      selected=isMonth||isAgenda?new Date(Date.UTC(selected.getUTCFullYear(),selected.getUTCMonth()+delta,1,12)):
        add(selected,delta*(isWeek?7:1));
      refreshQuery();
    }
    function accountStatus(account,error){
      if(!hasSales)return;
      accountLine.replaceChildren();
      const textByState={
        connected:T('Google Calendar connected','Calendrier Google connecté'),
        limited:T('Primary calendar only. Reconnect Google to select other calendars.','Calendrier principal seulement. Reconnectez Google pour choisir un autre calendrier.'),
        disconnected:T('Google Calendar disconnected','Calendrier Google déconnecté'),
        reconnect:T('Google authorization expired','Autorisation Google expirée'),
        unconfigured:T('Google Calendar is unavailable in this environment','Calendrier Google indisponible dans cet environnement'),
      };
      element('span',accountLine,{class:'pill',text:error?T('Google synchronization unavailable','Synchronisation Google indisponible'):
        textByState[account.status]||textByState.disconnected});
      element('span',accountLine,{class:'dim',text:timezone.replaceAll('_',' ')});
      button(accountLine,T('Refresh calendar','Actualiser le calendrier'),()=>void load(),{class:'text-button'});
      if(account.status!=='connected')button(accountLine,T('Google Workspace settings','Paramètres Google Workspace'),()=>navigate('workspace',true),
        {class:'text-button'});
      if(account.calendars?.length){
        const list=account.calendars.map(row=>[row.primary?'primary':row.id,row.name]);
        options(google,list,calendarId);
      }
      google.disabled=!account.calendars?.length;
    }

    async function form(entry,preset){
      if(entry?.kind==='event')return openRecordRoute('events',entry.id);
      if(entry?.kind==='task')return navigate('tasks',true,null,{params:{task:entry.id,...(!entry.mine&&{team:'1'})}});
      if(entry&&entry.opportunityId&&!entry.canEdit)return openRecordRoute('mail',entry.opportunityId,{tab:'calendar'});
      if(entry&&entry.source!=='google'&&!entry.canEdit)return;
      if(entry?.source==='google'&&!entry.canEdit){
        if(entry.url)window.open(entry.url,'_blank','noopener,noreferrer');
        else {
          const body=openDialog(entry.title||kindNames().google);
          element('p',body,{text:[entry.calendarName,entry.allDay?T('All day','Toute la journée'):localInput(entry.date).replace('T',' ')].filter(Boolean).join(' · ')});
        }
        return;
      }
      const body=openDialog(entry?T('Edit appointment','Modifier le rendez-vous'):T('Schedule appointment','Planifier un rendez-vous'));
      const status=notice(body), remote=entry?.source==='google';
      let existing=null;
      if(entry&&!remote){
        try{existing=await api(base+'/calendar/'+entry.id);}
        catch(error){text(status,error.message);return;}
      }
      if(!body.isConnected)return;
      const form=element('form',body,{class:'stack'});
      const subject=field(form,T('Title','Titre'),{value:entry?.title||'',attrs:{required:'',maxlength:180}});
      const grid=element('div',form,{class:'fields'});
      const initial=preset||localInput(entry?.date)||dayKey(selected)+'T09:00';
      const existingDuration=entry&&Number.isFinite(Date.parse(entry.endsAt))?Date.parse(entry.endsAt)-Date.parse(entry.date):1800000;
      const duration=existingDuration>0?existingDuration:1800000;
      const start=field(grid,T('Start','Début'),{value:initial,attrs:{type:'datetime-local',required:''}});
      const end=field(grid,T('End','Fin'),{value:localInput(new Date(+new Date(initial)+duration)),attrs:{type:'datetime-local',required:''}});
      let provider,kind,description,related;
      if(remote&&entry.recurring)element('p',form,{class:'dim',text:T('This change applies to this occurrence.','Ce changement s’applique à cette occurrence.')});
      if(!remote){
        kind=field(grid,T('Type','Type'),{tag:'select'});
        options(kind,['meeting','followup','reminder'].map(id=>[id,kindNames()[id]]),existing?.kind||'meeting');
        description=field(form,T('Notes','Notes'),{tag:'textarea',attrs:{maxlength:3000,rows:2},value:existing?.details});
        if(!entry){
          provider=field(grid,T('Calendar','Calendrier'),{tag:'select'});
          const writable=calendarAccount.calendars.filter(row=>['owner','writer'].includes(row.role));
          const choices=writable.map(row=>[row.primary?'primary':row.id,row.name]);
          options(provider,[...choices,['',T('CRM only','CRM uniquement')]],calendarId);
          related=field(grid,T('Related opportunity','Opportunité associée'),{tag:'select'});
          options(related,[['',T('None','Aucune')]],'');
          const filters=field(form,T('Find an opportunity','Rechercher une opportunité'),{attrs:{type:'search',maxlength:100}});
          let lookup=0;
          async function find(){
            const marker=++lookup;
            try{
              const {records}=await api(salesPath+'/records?kind=opportunity&q='+encodeURIComponent(filters.value));
              if(marker===lookup&&body.isConnected)options(related,[['',T('None','Aucune')],...records.map(row=>[row.id,row.name])],related.value);
            }catch(error){if(marker===lookup)text(status,error.message);}
          }
          filters.oninput=()=>void find();
          void find();
        }
      }
      const timeData=()=>({startsAt:localIso(start.value),endsAt:localIso(end.value)});
      const command=element('div',form,{class:'actions'});
      const save=element('button',command,{type:'submit',class:'button primary',text:T('Save appointment','Enregistrer le rendez-vous')});
      form.onsubmit=async event=>{
        event.preventDefault();save.disabled=true;text(status,'');
        try{
          if(remote)await api(rangeUrl('event'),'PATCH',{calendarId:entry.calendarId,id:entry.id,etag:entry.etag,title:subject.value,...timeData()});
          else await api(base+'/calendar/'+(existing?.id||crypto.randomUUID()),'PUT',{
            opportunityId:existing?.opportunityId||related?.value||null,title:subject.value,
            kind:kind.value,details:description.value,reminderMinutes:existing?.reminderMinutes??15,revision:existing?.revision||0,
            ...(!existing&&{sync:Boolean(provider.value),calendarId:provider.value}),...timeData(),
          });
          dialog.close();await load();
        }catch(error){text(status,error.message);}finally{save.disabled=false;}
      };
      if(entry)button(command,T('Cancel appointment','Annuler le rendez-vous'),async event=>{
        const control=event.currentTarget;control.disabled=true;
        try{
          if(remote)await api(rangeUrl('event'),'DELETE',{calendarId:entry.calendarId,id:entry.id,etag:entry.etag});
          else await api(base+'/calendar/'+existing.id+'/cancel','POST',{revision:existing.revision});
          dialog.close();await load();
        }catch(error){text(status,error.message);}finally{control.disabled=false;}
      });
      subject.focus();
    }

    const taskOrEvent=entry=>['task','event'].includes(entry.kind);
    function entryButton(parent,entry){
      const source=kindNames()[entry.kind];
      const title=entry.title||(entry.source==='google'?T('Untitled Google appointment','Rendez-vous Google sans titre'):source);
      const node=button(parent,title,()=>void form(entry),{class:'calendar-entry'});
      const start=entry.allDay?'':localInput(entry.date).slice(11);
      const hint=[start,source,entry.assignee,entry.recordName,entry.syncState&&stateNames()[entry.syncState]].filter(Boolean).join(' · ');
      node.dataset.kind=entry.kind;
      node.title=hint?title+' · '+hint:title;
      if(start)element('small',node,{text:start});
      if(entry.canEdit&&!taskOrEvent(entry)&&!entry.allDay){
        node.draggable=true;
        node.ondragstart=event=>{dragged=entry;event.dataTransfer?.setData('text/plain',entry.id);};
        node.ondragend=()=>{dragged=null;};
      }
      return node;
    }
    async function reschedule(entry,value){
      text(warning,'');
      try{
        const duration=Date.parse(entry.endsAt)-Date.parse(entry.date);
        const startsAt=localIso(value),endsAt=new Date(Date.parse(startsAt)+duration).toISOString();
        if(entry.source==='google')await api(rangeUrl('event'),'PATCH',{calendarId:entry.calendarId,id:entry.id,
          etag:entry.etag,title:entry.title,startsAt,endsAt});
        else {
          const saved=await api(base+'/calendar/'+entry.id);
          await api(base+'/calendar/'+entry.id,'PUT',{opportunityId:saved.opportunityId,title:saved.title,kind:saved.kind,
            details:saved.details,reminderMinutes:saved.reminderMinutes,revision:saved.revision,startsAt,endsAt});
        }
        await load();
      }catch(error){text(warning,error.message);}
    }
    function bindSlot(node,value,keepTime=false){
      if(!hasSales)return;
      node.ondragover=event=>{if(dragged){event.preventDefault();event.dataTransfer.dropEffect='move';}};
      node.ondrop=event=>{
        event.preventDefault();
        if(dragged){
          const entry=dragged;dragged=null;
          void reschedule(entry,keepTime?value.slice(0,10)+'T'+localInput(entry.date).slice(11):value);
        }
      };
    }
    function month(entries,start){
      const sheet=element('div',frame,{class:'calendar-scroll sheet',role:'region','aria-label':T('Calendar grid','Grille du calendrier'),tabindex:'0'});
      const grid=element('div',sheet,{class:'calendar-grid'});
      for(let index=0;index<7;index++)element('div',grid,{class:'calendar-weekday',text:label(add(start,index),{weekday:'short'})});
      for(let index=0;index<42;index++){
        const value=add(start,index),day=dayKey(value);
        const cell=element('section',grid,{class:'calendar-cell'+(value.getUTCMonth()!==selected.getUTCMonth()?' outside':'')});
        const dayButton=button(cell,String(value.getUTCDate()),()=>navigate('calendarDay',true,null,{params:{...moveQuery(),date:day}}),{class:'date-cell-button'});
        dayButton.setAttribute('aria-label',label(value,{dateStyle:'full'}));
        if(day===dayKey(dateKey()))dayButton.setAttribute('aria-current','date');
        const rows=entries.filter(row=>row.day===day);
        for(const row of rows.slice(0,3))entryButton(cell,row);
        if(rows.length>3)button(cell,T((rows.length-3)+' more',(rows.length-3)+' de plus'),
          ()=>navigate('calendarDay',true,null,{params:{...moveQuery(),date:day}}),{class:'text-button'});
        bindSlot(cell,day+'T09:00',true);
      }
    }
    function timeline(entries,start,columns){
      const scroll=element('div',frame,{class:'calendar-scroll time-scroll sheet',role:'region',
        'aria-label':T('Hourly calendar','Calendrier horaire'),tabindex:'0'});
      const matrix=element('div',scroll,{class:'time-grid '+(columns===7?'time-week':'time-day')});
      const dates=Array.from({length:columns},(_,index)=>add(start,index));
      element('div',matrix,{class:'calendar-weekday',text:timezone.split('/').at(-1).replaceAll('_',' ')});
      for(const value of dates)element('div',matrix,{class:'calendar-weekday',text:label(value,{weekday:'short',day:'numeric',month:'short'})});
      element('div',matrix,{class:'time-caption',text:T('All day','Toute la journée')});
      for(const day of dates){
        const cell=element('div',matrix,{class:'time-slot all-day'});
        for(const entry of entries.filter(row=>row.day===dayKey(day)&&row.allDay))entryButton(cell,entry);
      }
      for(const hour of hours){
        element('div',matrix,{class:'time-caption',text:time(hour),'data-hour':hour});
        for(const day of dates){
          const date=dayKey(day),when=date+'T'+time(hour);
          const cell=element('div',matrix,{class:'time-slot'});
          if(hasSales)button(cell,T('Schedule at ','Planifier à ')+label(day,{weekday:'long',day:'numeric'})+' '+time(hour),
            ()=>void form(null,when),{class:'free-slot',icon:'add',iconOnly:true});
          for(const entry of entries.filter(row=>row.day===date&&!row.allDay&&localInput(row.date).slice(11,13)===String(hour).padStart(2,'0')))entryButton(cell,entry);
          bindSlot(cell,when);
        }
      }
      const firstBusinessHour=matrix.querySelector('[data-hour="8"]');
      if(firstBusinessHour&&!entries.some(row=>row.allDay))scroll.scrollTop=firstBusinessHour.offsetTop-matrix.offsetTop-31;
    }
    function agenda(entries){
      const panel=element('div',frame,{class:'sheet agenda-list'});
      let day;
      for(const entry of entries){
        if(day!==entry.day){day=entry.day;element('h3',panel,{class:'agenda-day',text:label(dateKey(day),{dateStyle:'full'})});}
        entryButton(panel,entry);
      }
      if(!entries.length)element('p',panel,{class:'empty',text:T('No appointments in this period.','Aucun rendez-vous pour cette période.')});
    }
    async function load(){
      const epoch=++seq;
      const today=new Date(Date.UTC(selected.getUTCFullYear(),selected.getUTCMonth(),1,12));
      const start=isMonth?first(today):isWeek?first(selected):isAgenda?today:selected;
      const end=isMonth?add(start,41):isWeek?add(start,6):isAgenda?new Date(Date.UTC(selected.getUTCFullYear(),selected.getUTCMonth()+1,0,12)):selected;
      const query={start:dayKey(start),end:dayKey(end),tz:timezone};
      text(period,isMonth||isAgenda?label(selected,{month:'long',year:'numeric'}):label(start,{month:'short',day:'numeric'})+
        (isWeek?' – '+label(end,{month:'short',day:'numeric'}):''));
      frame.replaceChildren();const pending=loading(frame);text(warning,'');
      const fetchGoogle=hasSales?api(rangeUrl('range',{...query,calendarId})):Promise.resolve(null);
      const [cloud,local,events]=await Promise.allSettled([
        fetchGoogle,hasSales?api(salesPath+'/calendar-range?'+new URLSearchParams({...query,owner:employee})):[],
        canOpen('events')?api('/api/crm/website/events?'+new URLSearchParams(query)):[],
      ]);
      if(epoch!==seq||!frame.isConnected)return;
      pending.remove();
      if(cloud.status==='fulfilled'&&cloud.value)calendarAccount=cloud.value;
      accountStatus(calendarAccount,cloud.status==='rejected');
      if(local.status==='rejected'||events.status==='rejected')text(warning,T('Some CRM activities could not be loaded.','Certaines activités CRM n’ont pas pu être chargées.'));
      const googleResult=cloud.value;
      const overlap=new Map((googleResult?.linked||[]).map(row=>[row.id,row]));
      const activities=(local.value||[]).filter(row=>!overlap.get(row.id)?.cancelled&&!overlap.get(row.id)?.moved);
      const linked=new Map(activities.map(row=>[row.id,row]));
      const cloudRows=(googleResult?.events||[]).flatMap(row=>{
        if(overlap.get(row.linkedId)?.pending)return [];
        const associated=linked.get(row.linkedId);
        const due=localDay(row.date);
        if(associated)linked.delete(row.linkedId);
        const base={...row,day:due,...(associated&&{id:associated.id,source:'crm',kind:associated.kind,
          syncState:'synced',opportunityId:associated.opportunityId,canEdit:associated.canEdit})};
        if(!row.allDay)return [base];
        const entries=[];
        for(let value=dateKey(due)<start?start:dateKey(due);dayKey(value)<row.endsAt&&value<=end;value=add(value,1)){
          entries.push({...base,day:dayKey(value)});
        }
        return entries.length?entries:[base];
      });
      const entries=[...linked.values()].map(row=>({...row,allDay:row.allDay??row.kind==='task'})).concat(
        cloudRows,...(events.value||[]).map(row=>({...row,kind:'event',day:row.date,
          allDay:!/^\d\d:\d\d$/.test(row.eventTime||''),date:/^\d\d:\d\d$/.test(row.eventTime||'')?row.date+'T'+row.eventTime:row.date})));
      const filtered=entries.filter(row=>(!filter||row.kind===filter||filter==='followup'&&row.kind==='task')&&row.day>=query.start&&row.day<=query.end)
        .sort((a,b)=>a.day.localeCompare(b.day)||Number(b.allDay)-Number(a.allDay)||(Date.parse(a.date)||0)-(Date.parse(b.date)||0));
      if(!frame.isConnected)return;
      if(isMonth)month(filtered,start);
      else if(isAgenda)agenda(filtered);
      else timeline(filtered,start,isWeek?7:1);
    }
    await load();
  }

  window.ARTYCalendar={mount};
})();
