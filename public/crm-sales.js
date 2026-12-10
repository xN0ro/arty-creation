/* Arty CRM V3 sales records */
(() => {
  'use strict';

  const base = '/api/admin/crm/sales';
  const state = { kind: 'company', page: 1, filters: {}, team: null, request: 0, detailRequest: 0, mountRequest: 0 };
  const kinds = ['company', 'contact', 'lead', 'opportunity'];
  const language = () => I18n.language?.() === 'en' ? 'en' : 'fr';
  const T = (en, fr) => language() === 'en' ? en : fr;
  const words = {
    company:['Company','Entreprise'], contact:['Contact','Contact'], lead:['Lead','Prospect'], opportunity:['Opportunity','Opportunité'],
    name:['Name or working title','Nom ou titre provisoire'], industry:['Industry','Secteur'], category:['Business category','Catégorie d’entreprise'],
    website:['Website','Site Web'], address:['Business address','Adresse de l’entreprise'], phone:['Phone','Téléphone'], email:['Email','Courriel'],
    social:['Social links, one per line','Liens sociaux, un par ligne'], language:['Preferred language','Langue préférée'],
    source:['Source','Source'], tags:['Tags, comma separated','Étiquettes, séparées par des virgules'],
    relationship:['Relationship','Relation'], potential:['Partnership potential','Potentiel de partenariat'], notes:['Internal notes','Notes internes'],
    firstName:['First name','Prénom'], lastName:['Last name','Nom de famille'], title:['Job title','Fonction'],
    decisionRole:['Decision-making role','Rôle décisionnel'], method:['Preferred channel','Canal préféré'], consent:['Outreach consent','Consentement à la prospection'],
    consentOn:['Consent date','Date du consentement'], consentSource:['Consent evidence or source','Preuve ou source du consentement'],
    doNotContact:['Do not contact','Ne pas contacter'], priority:['Priority','Priorité'], stage:['Stage','Étape'],
    qualification:['Qualification','Qualification'], interest:['Interest or service','Intérêt ou service'], amountCents:['Estimated revenue (CAD)','Revenu estimé (CAD)'],
    closeOn:['Expected close date','Date de clôture prévue'], probability:['Closing probability (%)','Probabilité de clôture (%)'],
    nextAction:['Next action','Prochaine action'], followUpOn:['Follow-up date','Date de suivi'], reason:['Won or lost reason','Motif du gain ou de la perte'],
    fr:['French','Français'], en:['English','Anglais'], hot:['Hot','Chaud'], warm:['Warm','Tiède'], cold:['Cold','Froid'],
    new:['New','Nouveau'], qualified:['Qualified','Qualifié'], negotiation:['Negotiation','Négociation'], won:['Won','Gagné'], lost:['Lost','Perdu'],
    contacted:['Contacted','Contacté'], quote_sent:['Quote sent','Devis envoyé'], follow_up:['Follow-up','Suivi'], refunded:['Refunded','Remboursé'],
    prospect:['Prospect','Prospect'], active:['Active','Actif'], partner:['Partner','Partenaire'], inactive:['Inactive','Inactif'],
    low:['Low','Faible'], medium:['Medium','Moyen'], high:['High','Élevé'], meeting:['Meeting','Rencontre'], call:['Call','Appel'],
    unknown:['Unknown','Inconnu'], opted_in:['Opted in','Consentement donné'], opted_out:['Opted out','Consentement retiré'],
    note:['Note','Note'], created:['Created','Création'], updated:['Updated','Modification'], archived:['Archived','Archivage'],
    restored:['Restored','Restauration'], reassigned:['Reassigned','Réattribution'], convertedFromLead:['Converted from lead','Conversion d’un prospect'],
    convertedToOpportunity:['Converted to opportunity','Conversion en opportunité'], linkedLegacy:['Linked existing inquiry','Lien avec une demande existante'],
    merged:['Merged','Fusion'], mergeReceived:['Duplicate merged','Doublon fusionné'], mergedNote:['Note from merged record','Note du dossier fusionné'],
    attachmentAdded:['Attachment added','Pièce jointe ajoutée'],
    taskCreated:['Task created','Tâche créée'],taskCompleted:['Task completed','Tâche terminée'],taskUpdated:['Task updated','Tâche modifiée'],
    pipelineStage:['Pipeline stage changed','Étape de la filière modifiée'], agreement:['Agreement revised','Entente révisée'],
    quoteCreated:['Quote drafted','Devis créé'],quoteRevised:['Quote revised','Devis révisé'],quoteIssued:['Quote shared','Devis partagé'],
    quoteAccepted:['Quote accepted','Devis accepté'],quoteDeclined:['Quote declined','Devis refusé'],
    workspaceMailSent:['Gmail accepted the email','Gmail a accepté le courriel'],workspaceReply:['Gmail reply synced','Réponse Gmail synchronisée'],
    workspaceMeeting:['Calendar activity scheduled','Activité ou rappel planifié'],workspaceRescheduled:['Calendar activity rescheduled','Activité replanifiée'],
    workspaceCancelled:['Calendar activity cancelled','Activité annulée'],
    phoneSmsSent:['SMS sent','SMS envoyé'],phoneSmsReply:['Customer replied by SMS','Réponse du client par SMS'],
    phoneCallCompleted:['Call completed','Appel terminé'],
  };
  const options = {
    language:['fr','en'], relationship:['prospect','active','partner','inactive'], potential:['low','medium','high'],
    method:['email','phone','meeting'], consent:['unknown','opted_in','opted_out'],
    priority:['hot','warm','cold'], stage:['new','qualified','negotiation','won','lost'],
  };
  const saleFields = ['interest','priority','stage','qualification','amountCents','closeOn','probability','nextAction','followUpOn','source','reason','notes','tags'];
  const fields = {
    company:['industry','category','website','address','phone','email','social','language','source','tags','relationship','potential','notes'],
    contact:['firstName','lastName','title','decisionRole','email','phone','method','language','consent','consentOn','consentSource','doNotContact','source','notes'],
    lead:['email','phone',...saleFields], opportunity:saleFields,
  };
  const word = key => words[key] ? T(...words[key]) : key;

  function el(tag, parent, opts = {}) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(opts)) {
      if (key.startsWith('aria-')) node.setAttribute(key, value);
      else node[key] = value;
    }
    parent?.append(node);
    return node;
  }

  function button(parent, label, handler, primary = false) {
    return el('button', parent, {
      type: 'button', textContent: label,
      className: 'btn btn-sm ' + (primary ? 'btn-orange' : 'btn-ghost'), onclick: handler,
    });
  }

  function labeled(parent, label) {
    const wrap = el('label', parent);
    el('span', wrap, { textContent: label });
    return wrap;
  }

  function select(parent, rows, value = '') {
    const control = el('select', parent);
    for (const [key, title] of rows) el('option', control, { value: key, textContent: title });
    control.value = value;
    return control;
  }

  function field(parent, key, value = '') {
    const wrap = labeled(parent, word(key));
    if (options[key]) return select(wrap, [['','—'], ...options[key].map(choice => [choice, word(choice)])], value);
    if (['notes','qualification','social'].includes(key)) {
      return el('textarea', wrap, { rows: 3, value: Array.isArray(value) ? value.join('\n') : value, maxLength: 4000 });
    }
    if (key === 'doNotContact') return el('input', wrap, { type: 'checkbox', checked: value === true });
    if (key === 'amountCents') return el('input', wrap, { type: 'number', min: '0', step: '0.01', value: value === '' || value === null ? '' : value / 100 });
    if (key === 'probability') return el('input', wrap, { type: 'number', min: '0', max: '100', step: '1', value: value ?? '' });
    const type = key.endsWith('On') ? 'date' : key === 'website' ? 'url' : key === 'email' ? 'email' : 'text';
    return el('input', wrap, { type, name: key, value: Array.isArray(value) ? value.join(', ') : value });
  }

  async function api(path, method = 'GET', body) {
    const headers = { ...authH() };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await artyFetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || T('Could not complete the request.', 'Impossible de traiter la demande.'));
    }
    return response;
  }

  async function json(...args) {
    const response = await api(...args);
    return response.status === 204 ? null : response.json();
  }

  function notice(message, error = false) {
    state.notice.textContent = message || '';
    state.notice.setAttribute('role', error ? 'alert' : 'status');
  }

  async function action(control, work, localStatus) {
    if (control.disabled) return;
    control.disabled = true;
    if(localStatus)localStatus.textContent='';
    else notice('');
    try { await work(); }
    catch (error) {
      if(localStatus)localStatus.textContent=error.message;
      else notice(error.message, true);
    }
    finally { control.disabled = false; }
  }

  function picker(parent, kind, existing) {
    const group = el('div', parent, { className: 'crm-sales-picker' });
    const label = word(kind);
    const input = el('input', labeled(group, T('Find ' + label.toLowerCase(), 'Rechercher · ' + label.toLowerCase())), { type: 'search', maxLength:100 });
    const items = [['','—'], ...(existing ? [[existing.id, existing.name]] : [])];
    const control = select(labeled(group, label), items, existing?.id || '');
    const find = button(group, T('Find', 'Rechercher'), event => action(event.currentTarget, async () => {
      const data = await json('/records?' + new URLSearchParams({ kind, q: input.value, sort: 'name' }));
      const current = control.options[control.selectedIndex];
      const rows = data.records.map(item => [item.id, item.name]);
      if (current?.value && !rows.some(([id]) => id === current.value)) rows.unshift([current.value, current.textContent]);
      control.replaceChildren();
      for (const [value, textContent] of [['','—'], ...rows]) el('option', control, { value, textContent });
      control.value = current?.value || '';
    }));
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); find.click(); } });
    return control;
  }

  function websitePicker(parent, existing) {
    const group = el('div', parent, { className:'crm-sales-picker' });
    const input = el('input', labeled(group, T('Website customer email', 'Courriel du client Web')), { type:'search', value: existing?.email || '', maxLength:240 });
    const result = select(labeled(group, T('Linked website account', 'Compte Web associé')),
      [['','—'], ...(existing ? [[existing.id, existing.name]] : [])], existing?.id || '');
    button(group, T('Find account', 'Rechercher le compte'), event => action(event.currentTarget, async () => {
      const { match } = await json('/website?' + new URLSearchParams({ email: input.value }));
      if (!match) { notice(T('No account is available for that email.', 'Aucun compte accessible pour ce courriel.')); return; }
      result.replaceChildren();
      el('option', result, { value:'', textContent:'—' });
      el('option', result, { value: match.id, textContent: match.name });
      result.value = match.id;
    }));
    return result;
  }

  function formDetails(controls) {
    return Object.fromEntries(Object.entries(controls).map(([key, control]) => {
      let value = control.value;
      if (key === 'doNotContact') value = control.checked;
      if (key === 'tags' || key === 'social') value = value.split(key === 'tags' ? ',' : '\n').map(s => s.trim()).filter(Boolean);
      if (key === 'amountCents') value = value === '' ? null : Math.round(Number(value) * 100);
      if (key === 'probability') value = value === '' ? null : Number(value);
      return [key, value];
    }));
  }

  function edit(parent, record, options={}) {
    const form = el('form', parent, { className:'crm-sales-form' });
    const kind = record?.kind || options.kind || state.kind;
    const grid = el('div', form, { className:'crm-sales-fields' });
    const quick=!record&&options.quick;
    const essential={lead:['email','phone','interest','notes'],contact:['firstName','lastName','email','phone','notes'],
      company:['industry','email','phone','notes'],opportunity:['interest','notes']}[kind];
    const name = kind === 'contact' ? null : field(grid, 'name', record?.name||options.defaults?.name);
    if(quick&&kind==='lead')name.labels[0].firstChild.textContent=T('Customer name','Nom du client');
    if (name) { name.required = true; name.maxLength = 180; }
    const advanced=quick?el('div',el('details',form,{className:'quick-advanced'}),{className:'crm-sales-fields'}):grid;
    if(quick){
      const disclosure=el('summary',null,{textContent:T('More details','Plus de détails')});
      advanced.parentElement.prepend(disclosure);
    }
    const visibleKeys=quick?[...essential,...fields[kind].filter(key=>!essential.includes(key))]:fields[kind];
    const controls=Object.fromEntries(visibleKeys.filter(key=>!record?.pipeline||key!=='stage').map(key=>[
      key,field(quick&&!essential.includes(key)?advanced:grid,key,record?.details[key]??options.defaults?.[key]),
    ]));
    if(quick&&controls.notes)controls.notes.labels[0].classList.add('quick-notes');
    const links = record?.parents || [];
    const company = kind !== 'company' ? picker(advanced, 'company',links.find(r => r.id === record?.companyId)||options.company) : null;
    const contact = ['lead','opportunity'].includes(kind) ? picker(advanced, 'contact',links.find(r => r.id === record?.contactId)||options.contact) : null;
    const website = kind === 'contact' && (currentUser.role === 'admin' || currentUser.permissions?.includes('customers')) ? websitePicker(advanced, record?.website) : null;
    const team = options.team || state.team;
    const owner = team?.canAssign
      ? select(labeled(advanced, T('Assigned salesperson', 'Responsable commercial')),
        [...(team.canUnassign ? [['',T('Unassigned','Non assigné')]] : []), ...team.people.map(person => [person.email, person.name])],
        record ? record.owner?.email || '' : currentUser.email) : null;
    const initialOwner = owner?.value;
    const initialWebsite = website?.value;
    const save = el('button', form, { type:'submit', className:'btn btn-orange btn-sm', textContent:quick&&kind==='lead'?
      T('Create lead','Créer le prospect'):T('Save record', 'Enregistrer') });
    const localStatus=options.saved?el('p',form,{className:'notice',role:'alert'}):null;
    form.onsubmit = event => {
      event.preventDefault();
      action(save, async () => {
        const payload = { details: formDetails(controls) };
        if (name) payload.name = name.value;
        if (company && company.value !== (record?.companyId || '')) payload.companyId = company.value;
        if (contact && contact.value !== (record?.contactId || '')) payload.contactId = contact.value;
        if (website && website.value !== initialWebsite) payload.websiteUserId = website.value;
        if (owner && owner.value !== initialOwner) payload.owner = owner.value;
        if (!record) payload.kind = kind;
        else payload.revision = record.revision;
        const saved = await json(record ? '/records/' + record.id : '/records', record ? 'PATCH' : 'POST', payload);
        if(options.saved)await options.saved(saved);
        else {
          await refreshRecord(saved.id);
          notice(T('Record saved.', 'Dossier enregistré.'));
        }
      },localStatus);
    };
    if(quick)(name||controls.firstName)?.focus();
  }

  function paging(parent, page, more, change) {
    const actions = el('div', parent, { className:'crm-sales-actions' });
    if (page > 1) button(actions, T('Previous', 'Précédent'), () => change(page - 1));
    if (more) button(actions, T('Next', 'Suivant'), () => change(page + 1));
  }

  async function readFile(file) {
    if (!file || file.size > 2097152) throw new Error(T('Choose a file under 2 MB.', 'Choisissez un fichier de moins de 2 Mo.'));
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(T('Could not read file.', 'Impossible de lire le fichier.')));
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(file);
    });
  }

  async function download(path, name) {
    const response = await api(path);
    const url = URL.createObjectURL(await response.blob());
    const link = el('a', document.body, { href:url, download:name });
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function detailPanels(parent, record, historyPage, linkPage) {
    const path = '/records/' + record.id;
    if (record.related.length || linkPage > 1) {
      const block = el('section', parent);
      el('h4', block, { textContent:T('Linked records', 'Dossiers associés') });
      for (const item of record.related) button(block, word(item.kind) + ' · ' + item.name, () => openRecord(item.id));
      paging(block, linkPage, record.moreLinks, page => openRecord(record.id, historyPage, page));
    }
    if (record.legacy) {
      const block = el('section', parent);
      el('h4', block, { textContent:T('Existing inquiry', 'Demande existante') });
      el('p', block, { textContent: record.legacy.title + ' · ' + word(record.legacy.status) });
      if (!record.legacy.archived) button(block, T('Open original CRM record', 'Ouvrir la fiche CRM originale'),
        () => window.ARTYCRM.openLeadByKey(record.legacy.kind, encodeURIComponent(record.legacy.id)));
      for (const event of record.legacy.history) el('p', block, { textContent: [word(event.type), event.note].filter(Boolean).join(' · ') });
    }
    if (record.website?.canOpenHistory) button(parent, T('Open website customer history', 'Ouvrir l’historique client Web'), async () => {
      await window.ARTYCRM.section('customers');
      await window.ARTYCRM.openCustomer(encodeURIComponent(record.website.email));
    });

    const activity = el('section', parent);
    el('h4', activity, { textContent:T('Communication and record history', 'Communications et historique') });
    for (const event of record.history) {
      const row = el('div', activity, { className:'crm-sales-history' });
      el('strong', row, { textContent:word(event.action) });
      el('small', row, { textContent:[event.actor, new Date(event.happened_at).toLocaleString(language() + '-CA')].filter(Boolean).join(' · ') });
      if (event.value) el('p', row, { textContent:event.action === 'stage' ? word(event.value) : event.value });
    }
    paging(activity, historyPage, record.moreHistory, page => openRecord(record.id, page, linkPage));
    if (!record.archived) {
      const form = el('form', activity, { className:'crm-sales-form' });
      const method = select(labeled(form, T('Communication type', 'Type de communication')), ['note','call','meeting','email'].map(key => [key,word(key)]), 'note');
      const body = el('textarea', labeled(form, T('Summary', 'Résumé')), { required:true, maxLength:4000, rows:2 });
      const save = el('button', form, { type:'submit', className:'btn btn-ghost btn-sm', textContent:T('Log communication', 'Consigner') });
      form.onsubmit = event => {
        event.preventDefault();
        action(save, async () => { await json(path + '/history', 'POST', { method:method.value, body:body.value }); await openRecord(record.id); });
      };
    }

    const files = el('section', parent);
    el('h4', files, { textContent:T('Attachments', 'Pièces jointes') });
    for (const item of record.attachments) button(files, item.name, event => action(event.currentTarget, () => download(path + '/attachments/' + item.id, item.name)));
    if (!record.archived) {
      const input = el('input', labeled(files, T('PDF, PNG or JPEG · up to 2 MB', 'PDF, PNG ou JPEG · 2 Mo maximum')),
        { type:'file', accept:'application/pdf,image/png,image/jpeg' });
      button(files, T('Attach file', 'Joindre'), event => action(event.currentTarget, async () => {
        const file = input.files[0];
        await json(path + '/attachments', 'POST', { base64:await readFile(file), name:file.name });
        await openRecord(record.id);
      }));
    }
  }

  function controlsFor(parent, record) {
    const path = '/records/' + record.id;
    const actions = el('div', parent, { className:'crm-sales-actions' });
    if (record.kind==='opportunity'&&!record.archived&&window.ARTYWorkspace) button(actions,
      T('Email and Calendar','Courriel et calendrier'),()=>window.ARTYWorkspace.open(record.id));
    if (record.kind==='opportunity' && window.ARTYPipeline) button(actions,
      record.pipeline?T('Open pipeline and quotes','Ouvrir la filière et les devis'):T('Add to a pipeline','Ajouter à une filière'),
      async()=>{await window.ARTYCRM.section('pipelines');await window.ARTYPipeline.openOpportunity(record.id);});
    if (!record.merged && !record.converted) button(actions,
      record.archived ? T('Restore', 'Restaurer') : T('Archive', 'Archiver'),
      event => action(event.currentTarget, async () => {
        await json(path + '/archive', 'PATCH', { archived: !record.archived, revision: record.revision });
        state.detail.replaceChildren();
        await showList();
      }));
    if (record.archived) return;
    if (record.kind === 'lead' && record.details.stage === 'qualified') {
      button(actions, T('Convert to opportunity', 'Convertir en opportunité'), event => action(event.currentTarget, async () => {
        const saved = await json(path + '/convert', 'POST', { revision:record.revision });
        await switchKind('opportunity', saved.id);
      }), true);
    }
    const candidates = el('div', parent, { className:'crm-sales-duplicates' });
    button(actions, T('Find duplicates', 'Rechercher les doublons'), event => action(event.currentTarget, async () => {
      const matches = await json(path + '/duplicates');
      candidates.replaceChildren();
      if (!matches.length) el('p', candidates, { textContent:T('No likely duplicates found.', 'Aucun doublon probable.') });
      for (const source of matches) {
        const row = el('div', candidates, { className:'crm-sales-actions' });
        el('span', row, { textContent:source.name });
        button(row, T('Review', 'Examiner'), () => openRecord(source.id));
        button(row, T('Merge into this record', 'Fusionner dans ce dossier'), event => {
          if (!confirm(T('Keep this record and archive the duplicate?', 'Conserver ce dossier et archiver le doublon?'))) return;
          action(event.currentTarget, async () => {
            await json(path + '/merge', 'POST', { sourceId:source.id, sourceRevision:source.revision, revision:record.revision });
            await refreshRecord(record.id);
          });
        });
      }
    }));
  }

  async function openRecord(id, historyPage = 1, linkPage = 1) {
    const request = ++state.detailRequest;
    try {
      const record = await json('/records/' + id + '?' + new URLSearchParams({ historyPage, linkPage }));
      if (request !== state.detailRequest) return;
      state.detail.replaceChildren();
      const title = el('h3', state.detail, { textContent:record.name, tabIndex:-1 });
      if (record.archived) el('p', state.detail, { textContent:record.merged ? T('Merged record', 'Dossier fusionné') : T('Archived record', 'Dossier archivé') });
      controlsFor(state.detail, record);
      if(!record.archived)window.ARTYOperations?.record(state.detail,record);
      if (!record.archived) edit(state.detail, record);
      detailPanels(state.detail, record, historyPage, linkPage);
      title.focus();
    } catch (error) {
      if (request === state.detailRequest) notice(error.message, true);
    }
  }

  async function refreshRecord(id) {
    await showList();
    await openRecord(id);
  }

  async function showList() {
    const request = ++state.request;
    try {
      const { records, more } = await json('/records?' + new URLSearchParams({ ...state.filters, kind:state.kind, page:state.page,closed:state.closed?'1':'' }));
      if (request !== state.request) return;
      state.list.replaceChildren();
      if(state.managed&&records.length){
        const table=el('table',el('div',state.list,{className:'data-table-wrap sheet'}),{className:'data-table'});
        const head=el('tr',el('thead',table));
        for(const label of [T('Name','Nom'),T('Status','Statut'),T('Owner','Responsable'),T('Next follow-up','Prochain suivi')])el('th',head,{scope:'col',textContent:label});
        const body=el('tbody',table);
        for(const item of records){
          const row=el('tr',body);
          button(el('td',row),item.name,()=>window.ARTYCRM.record(item.kind,item.id)).classList.add('text-button');
          el('td',row,{textContent:word(item.pipelineStage||item.details.stage||item.details.relationship)||'—'});
          el('td',row,{textContent:item.owner?.name||'—'});
          el('td',row,{textContent:item.details.followUpOn||'—'});
        }
      }else{
        for (const item of records) {
          const row = button(state.list, item.name, () => openRecord(item.id));
          row.classList.add('crm-sales-record');
          const status = item.details.stage || item.details.relationship;
          for (const value of [status && word(status), item.owner?.name, item.details.followUpOn].filter(Boolean)) {
            el('small', row, { textContent:value });
          }
        }
      }
      if (records.length === 0) el('p', state.list, { textContent:T('No matching records.', 'Aucun dossier correspondant.') });
      paging(state.list, state.page, more, page => { state.page = page; state.onState?.({page:page===1?'':page}); showList(); });
    } catch (error) {
      if (request === state.request) { state.list.replaceChildren(); notice(error.message, true); }
    }
  }

  function filterSchema(form) {
    const sale = ['lead','opportunity'].includes(state.kind);
    const controls = { q:el('input', labeled(form, T('Search records', 'Rechercher un dossier')), { type:'search', maxLength:100, value:state.filters.q || '' }) };
    const choices = [
      ['sort', T('Sort by', 'Trier par'), [['updated',T('Last updated', 'Dernière mise à jour')], ['name',T('Name', 'Nom')],
        ...(sale ? [['closing',T('Expected close', 'Clôture prévue')],['value',T('Estimated revenue', 'Revenu estimé')],['followup',T('Follow-up date', 'Date de suivi')]] : [])]],
      ['archived', T('Visibility', 'Visibilité'), [['', T('Active records', 'Dossiers actifs')], ['1', T('Archived records', 'Dossiers archivés')]]],
    ];
    if (state.team?.canAssign) choices.push(['owner', T('Owner', 'Responsable'), [['','—'], ...state.team.people.map(p => [p.email,p.name])]]);
    if (sale) choices.push(
      ['stage', word('stage'), [['','—'], ...options.stage.map(key => [key,word(key)])]],
      ['priority', word('priority'), [['','—'], ...options.priority.map(key => [key,word(key)])]],
      ['due', T('Follow-ups', 'Suivis'), [['',T('All', 'Tous')],['1',T('Due or overdue', 'À faire ou en retard')]]],
    );
    for (const [key, label, values] of choices) controls[key] = select(labeled(form, label), values, state.filters[key] || values[0][0]);
    return controls;
  }

  function render() {
    state.view.replaceChildren();
    if(!state.managed){
      const nav = el('div', state.view, { className:'crm-sales-actions' });
      for (const kind of kinds) {
        const tab = button(nav, word(kind), () => switchKind(kind), state.kind === kind);
        tab.setAttribute('aria-pressed', String(state.kind === kind));
      }
    }
    const form = el('form', state.view, { className:'crm-sales-filters' });
    const controls = filterSchema(form);
    el('button', form, { type:'submit', className:'btn btn-ghost btn-sm', textContent:T('Apply filters', 'Appliquer les filtres') });
    form.onsubmit = event => {
      event.preventDefault();
      state.filters = Object.fromEntries(Object.entries(controls).map(([key, control]) => [key,control.value]));
      state.page = 1;
      state.onState?.({...state.filters,page:''});
      notice('');
      showList();
    };
    if(state.managed){
      button(form,T('New record','Nouveau dossier'),()=>window.ARTYRecord.create(state.kind),true);
      state.list=el('div',state.view,{className:'workspace-record-list'});
      return;
    }
    const columns = el('div', state.view, { className:'crm-sales-grid' });
    const left = el('div', columns);
    button(left, T('New record', 'Nouveau dossier'), () => {
      state.detailRequest++;
      state.detail.replaceChildren();
      el('h3', state.detail, { textContent:T('New record', 'Nouveau dossier') + ' · ' + word(state.kind) });
      edit(state.detail, null);
      state.detail.querySelector('input')?.focus();
    }, true);
    state.list = el('div', left, { className:'crm-sales-list' });
    state.detail = el('article', columns, { className:'crm-sales-detail' });
  }

  async function switchKind(kind, id) {
    state.kind = kind;
    state.page = 1;
    state.filters = {};
    state.detailRequest++;
    notice('');
    render();
    await showList();
    if (id) await openRecord(id);
  }

  async function mount(host,kind,options={}) {
    const request = ++state.mountRequest;
    if (kinds.includes(kind)) { state.kind=kind; state.page=1; state.filters={}; }
    state.managed=Boolean(options.state);
    state.closed=Boolean(options.closed);
    state.onState=options.onState;
    if(state.managed){
      state.filters=Object.fromEntries(['q','sort','owner','archived','stage','priority','due'].map(key=>[key,options.state.get(key)||'']));
      state.page=Number(options.state.get('page'))||1;
    }
    state.request++;
    state.detailRequest++;
    state.notice = el('p', host, { className:'crm-sales-notice', role:'status' });
    state.view = el('div', host, { className:'crm-sales' });
    try {
      const team = await json('/team');
      if (request !== state.mountRequest) return;
      state.team = team;
      render();
      await showList();
    } catch (error) {
      if (request !== state.mountRequest) return;
      notice(error.message, true);
      const retry = button(state.view, T('Retry', 'Réessayer'), () => { state.notice.remove(); state.view.remove(); mount(host,kind,options); });
      retry.focus();
    }
  }

  async function fromLegacy(kind, id) {
    const record = await json('/legacy', 'POST', { kind, id:String(id) });
    window.ARTYCRM.closeLeadEditor();
    return open('opportunity',record.id);
  }

  async function open(kind,id) {
    const tabs={company:'companies',contact:'contacts',lead:'leads',opportunity:'opportunities'};
    if(window.ARTYCRM.record)return window.ARTYCRM.record(kind,id,{key:tabs[kind]});
    await window.ARTYCRM.section(tabs[kind]);
    await switchKind(kind,id);
  }

  window.ARTYSales = { mount, fromLegacy, open, openOpportunity:id=>open('opportunity',id), edit, readFile,download,word, create:kind=>{
    if(window.ARTYRecord)return window.ARTYRecord.create(kind);
    if (!state.detail || !kinds.includes(kind)) return;
    state.detail.replaceChildren();
    state.detail.hidden=false;
    el('h3', state.detail, { textContent:T('New record', 'Nouveau dossier') + ' · ' + word(kind) });
    state.kind=kind;
    edit(state.detail,null);
    state.detail.querySelector('input')?.focus();
  } };
})();
