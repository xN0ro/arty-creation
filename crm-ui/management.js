'use strict';

(() => {
  const route=salesPath;
  const ruleNames=()=>({
    followup_due:T('Scheduled follow-up','Suivi prévu'),
    new_inquiry:T('New lead to contact','Nouveau prospect à contacter'),
    customer_reply:T('Customer reply to review','Réponse client à examiner'),
    quote_expiring:T('Quote nearing expiry','Devis bientôt expiré'),
    agreement_renewal:T('Partnership renewal','Renouvellement de partenariat'),
  });
  const detailDate=value=>new Intl.DateTimeFormat(T('en-CA','fr-CA'),{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));

  async function action(control,notice,work) {
    if(control.disabled)return;
    control.disabled=true;
    text(notice,'');
    try { await work(); }
    catch(error){text(notice,error.message);}
    finally {control.disabled=false;}
  }

  async function automation(content) {
    const host=element('div',content,{class:'stack'});
    async function render(message) {
      const data=await api(route+'/automation');
      if(!host.isConnected)return;
      host.replaceChildren();
      if(message)element('p',host,{role:'status',text:message});
      const pane=panelFor(host,T('Personal task rules','Règles de tâches personnelles'),'tasks');
      element('p',pane,{class:'status',text:T('Rules create internal tasks for records you own.','Les règles créent des tâches internes pour les dossiers qui vous sont assignés.')});
      for(const rule of data.rules) {
        const row=element('form',pane,{class:'operation-row'});
        row.onsubmit=event=>event.preventDefault();
        const label=element('div',row,{class:'row-main'});
        element('strong',label,{text:ruleNames()[rule.trigger]});
        if(rule.lastRunOn)element('small',label,{text:T('Last run · ','Dernière exécution · ')+date(rule.lastRunOn)});
        const controls=element('div',row,{class:'actions'});
        const on=field(controls,T('Enabled','Activée'),{attrs:{type:'checkbox'}});
        on.checked=rule.enabled;
        const days=field(controls,T('Days ahead','Jours d’avance'),{value:rule.leadDays,attrs:{type:'number',min:'0',max:'30',required:''}});
        const status=element('p',row,{role:'alert',class:'notice'});
        const save=button(controls,T('Save rule','Enregistrer la règle'),()=>action(save,status,async()=>{
          if(!row.reportValidity())return;
          await api(route+'/automation/'+rule.trigger,'PUT',{enabled:on.checked,leadDays:Number(days.value),revision:rule.revision});
          await render(T('Rule saved.','Règle enregistrée.'));
        }));
        if(rule.enabled){
          const run=button(controls,T('Run now','Exécuter'),()=>action(run,status,async()=>{
            const done=await api(route+'/automation/'+rule.trigger+'/run','POST',{});
            await render(T('Tasks created','Tâches créées')+' · '+done.tasksCreated);
          }),{class:'button primary'});
        }
      }
      const history=panelFor(host,T('Rule history','Historique des règles'),'tasks');
      if(!data.history.length)element('p',history,{class:'empty',text:T('No runs yet.','Aucune exécution pour le moment.')});
      for(const entry of data.history){
        const row=element('div',history,{class:'operation-row'});
        element('strong',row,{text:ruleNames()[entry.trigger]});
        element('span',row,{text:detailDate(entry.startedAt)+' · '+(entry.mode==='scheduled'?T('Scheduled','Planifiée'):T('Manual','Manuelle'))});
        element('span',row,{class:'pill',text:T('Tasks created','Tâches créées')+' · '+entry.tasksCreated});
      }
    }
    await render();
  }

  function table(parent,headers) {
    const scroll=element('div',parent,{class:'data-table-wrap',tabindex:'0',role:'region','aria-label':T('Report table','Tableau du rapport')});
    const grid=element('table',scroll,{class:'data-table'});
    const head=element('tr',element('thead',grid));
    for(const label of headers)element('th',head,{scope:'col',text:label});
    return element('tbody',grid);
  }

  function cells(parent,values) {
    const row=element('tr',parent);
    for(const value of values)element('td',row,{text:value});
    return row;
  }

  function targetEditor(person,month,refresh) {
    const body=openDialog(T('Monthly sales target','Objectif mensuel de vente'));
    const form=element('form',body,{class:'stack'});
    element('strong',form,{text:person.name||person.email});
    const target=field(form,T('Target in CAD','Objectif en CAD'),{
      value:person.targetCents==null?'':person.targetCents/100,attrs:{type:'number',min:'0',step:'.01',max:'100000000'},
    });
    element('p',form,{text:T('Leave the amount empty to clear a target.','Laissez le montant vide pour effacer un objectif.')});
    const status=element('p',form,{class:'notice',role:'alert'});
    const submit=element('button',form,{type:'submit',class:'button primary',text:T('Save target','Enregistrer l’objectif')});
    form.onsubmit=event=>{
      event.preventDefault();
      action(submit,status,async()=>{
        await api(route+'/reports/targets/'+encodeURIComponent(person.id),'PUT',{
          month,targetCents:Math.round(Number(target.value)*100),revision:person.revision,
        });
        dialog.close();
        await refresh();
      });
    };
  }

  async function reports(content) {
    const filters=element('form',content,{class:'actions report-filters'});
    const currentMonth=new Intl.DateTimeFormat('fr-CA',{timeZone:'America/Toronto',dateStyle:'short'}).format(new Date()).slice(0,7);
    const month=field(filters,T('Month','Mois'),{value:currentMonth,attrs:{type:'month',required:''}});
    const scope=field(filters,T('Scope','Portée'),{tag:'select'});
    element('option',scope,{value:'0',text:T('My records','Mes dossiers')});
    if(currentUser.role==='admin'||allowed('crm_manager')){element('option',scope,{value:'1',text:currentUser.role==='admin'?T('All salespeople','Tous les vendeurs'):T('My team','Mon équipe')});scope.value='1';}
    element('p',content,{class:'dim',text:T('This report measures assigned CRM opportunities and monthly targets, not all storefront sales. Company-wide receipts are in Sales analytics.','Ce rapport mesure les opportunités CRM attribuées et les objectifs mensuels, et non toutes les ventes du site. Les encaissements globaux sont dans Statistiques de vente.')});
    const mode=field(filters,T('Payments','Paiements'),{tag:'select'});
    element('option',mode,{value:'live',text:T('Live records','Dossiers réels')});
    element('option',mode,{value:'test',text:T('Test records','Dossiers de test')});
    const submit=element('button',filters,{type:'submit',class:'button primary',text:T('Apply','Appliquer')});
    const status=element('p',content,{class:'notice',role:'alert'});
    const surface=element('div',content,{class:'stack'});
    async function refresh() {
      const pending=loading(surface);
      try {
        const value=await api(route+'/reports?'+new URLSearchParams({month:month.value,team:scope.value,mode:mode.value}));
        if(!surface.isConnected)return;
        surface.replaceChildren();
        scope.value=value.team?'1':'0';
        const columns=element('div',surface,{class:'overview'});
        const left=element('div',columns,{class:'column'}), right=element('div',columns,{class:'column'});
        const forecast=element('div',panelFor(left,T('Pipeline and forecast','Filière et prévisions'),'pipelines'),{class:'detail-body'});
        describe(forecast,[
          [T('Open opportunities','Opportunités actives'),value.totals.open],
          [T('Won this month','Gagnées ce mois-ci'),value.totals.won],
          [T('Lost this month','Perdues ce mois-ci'),value.totals.lost],
          [T('Open value due this month','Valeur prévue ce mois-ci'),money(value.totals.forecastCents/100)],
          [T('Probability-weighted value','Valeur pondérée'),value.totals.probabilityCount?money(value.totals.weightedCents/100):T('No probability set','Aucune probabilité définie')],
          [T('New leads','Nouveaux prospects'),value.leads.created],
          [T('Converted leads from this cohort','Prospects convertis de cette cohorte'),value.leads.converted],
        ]);
        if(value.payment){
          const panel=element('div',panelFor(right,T('Collected payments','Paiements encaissés'),'orders'),{class:'detail-body'});
          describe(panel,[
            [T('Captured','Encaissé'),money(value.payment.capturedCents/100)],
            [T('Refunded in the period','Remboursé dans la période'),money(value.payment.refundedCents/100)],
            [T('Net collected','Net encaissé'),money(value.payment.netCents/100)],
            [T('Configured sales targets','Objectifs configurés'),value.targetCents==null?T('No target set','Aucun objectif défini'):money(value.targetCents/100)],
          ]);
          if(value.targetCents && value.mode==='live'){
            element('meter',panel,{min:'0',max:value.targetCents,value:Math.max(0,Math.min(value.payment.netCents,value.targetCents)),
              'aria-label':T('Progress toward configured targets','Progression vers les objectifs')});
          }
          const sources=[value.payment.includes.orders&&T('quoted orders','commandes sur devis'),
            value.payment.includes.events&&T('linked events','événements associés')].filter(Boolean).join(' · ');
          element('p',panel,{class:'operation-text',text:T('Payment sources ','Sources de paiement ')+sources+
            (value.mode==='test'?' · '+T('test records','dossiers de test'):'')});
        }
        const funnel=panelFor(right,T('Pipeline stages','Étapes des filières'),'pipelines');
        const stages=table(funnel,[T('Pipeline','Filière'),T('Stage','Étape'),T('Records','Dossiers')]);
        for(const row of value.stages)cells(stages,[row.pipeline?T(row.pipeline.en,row.pipeline.fr):'—',
          row.label?T(row.label.en,row.label.fr):row.outcome==='open'?T('Open','Ouverte'):row.outcome==='won'?T('Won','Gagnée'):T('Lost','Perdue'),row.count]);
        if(!value.stages.length)element('p',funnel,{class:'empty',text:T('No opportunities in scope.','Aucune opportunité dans cette sélection.')});
        const performance=panelFor(surface,T('Team performance and targets','Performance et objectifs de l’équipe'),'opportunity');
        const headers=[T('Employee','Membre'),T('Open','Actives'),T('Won','Gagnées'),T('Lost','Perdues'),T('Forecast','Prévisions'),T('Target','Objectif')];
        if(value.payment)headers.push(T('Net collected','Net encaissé'));
        if(value.canManageTargets)headers.push(T('Manage','Gérer'));
        const people=table(performance,headers);
        for(const person of value.people){
          const row=cells(people,[person.name||person.email,person.open,person.won,person.lost,
            money(person.forecastCents/100),person.targetCents==null?'—':money(person.targetCents/100),...(value.payment?[money(person.netCents/100)]:[])]);
          if(value.canManageTargets)button(element('td',row),T('Edit target','Modifier l’objectif'),()=>targetEditor(person,value.period,refresh));
        }
      } finally { pending.remove(); }
    }
    filters.onsubmit=event=>{event.preventDefault();void action(submit,status,refresh);};
    await refresh();
  }

  async function readiness(content) {
    const state=await api('/api/crm/readiness');
    if(!content.isConnected)return;
    const enabled=value=>value?T('Enabled','Activé'):T('Disabled','Désactivé');
    const panel=element('div',panelFor(content,T('Release configuration','Configuration de mise en service'),'settings'),{class:'detail-body'});
    describe(panel,[[T('Database and migrations','Base de données et migrations'),state.database?T('Ready','Prêtes'):T('Unavailable','Indisponibles')],
      [T('Session origin','Origine de session'),state.origin==='https'?'HTTPS':T('Local review','Révision locale')],
      [T('CRM transactional email','Courriels transactionnels CRM'),enabled(state.crmMail)],
      [T('Test checkout flag','Option de paiement de test'),enabled(state.testCheckout)],
      [T('Live quote checkout','Paiement réel des devis'),enabled(state.liveCheckout)],
      [T('Google OAuth configuration','Configuration OAuth Google'),state.workspaceConfigured?T('Ready to connect','Prêt à connecter'):T('Setup required','Configuration requise')],
      [T('Gmail sending','Envoi Gmail'),enabled(state.gmailSend)],[T('Gmail synchronization','Synchronisation Gmail'),enabled(state.gmailSync)],
      [T('Scheduled task rules','Règles de tâches planifiées'),enabled(state.taskRules)]]);
  }

  window.ARTYManagement={automation,reports,readiness};
})();
