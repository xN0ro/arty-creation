(function(){
  'use strict';
  const labels={
    legalName:['Nom commercial légal','Legal business name'],address:['Adresse légale','Legal address'],
    email:['Courriel commercial','Business email'],phone:['Téléphone commercial','Business phone'],neq:['NEQ','NEQ'],
    gstHst:['Numéro TPS/TVH','GST/HST number'],qst:['Numéro TVQ','QST number'],
    privacyOfficerTitle:['Titre de la personne responsable','Privacy officer title'],
    privacyEmail:['Courriel de confidentialité','Privacy officer email'],
    shippingTimingFr:['Délais de préparation et livraison (FR)','Preparation and delivery timing (FR)'],
    shippingTimingEn:['Délais de préparation et livraison (EN)','Preparation and delivery timing (EN)']
  };
  const en=()=>I18n.language()==='en';
  const tr=(fr,english)=>en()?english:fr;
  const host=()=>document.getElementById('adminLegalPanel');
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  let openRequest;
  async function api(path,method='GET',data){
    const response=await artyFetch('/api/admin/legal'+path,{method,headers:authH(),...(data?{body:JSON.stringify(data)}:{})});
    if(!response.ok){
      const detail=await response.json().catch(()=>({}));
      throw new Error(detail.error||tr('Action impossible.','Could not complete this action.'));
    }
    return response;
  }
  function control(text,name,value='',type='text',required=false){
    return '<label>'+esc(text)+'<input type="'+type+'" name="'+name+'" value="'+esc(value)+'" '+(required?'required':'')+'></label>';
  }
  function action(label,kind='submit'){return '<button type="'+kind+'" class="btn btn-teal btn-sm">'+esc(label)+'</button>';}
  function options(entries,current){return entries.map(([value,label])=>'<option value="'+value+'" '+(value===current?'selected':'')+'>'+esc(label)+'</option>').join('');}
  function jsonForm(form){
    const data=Object.fromEntries(new FormData(form));
    for(const input of form.querySelectorAll('input[type="checkbox"]'))data[input.name]=input.checked;
    return data;
  }
  function setStatus(node,message){node.querySelector('[role="status"]').textContent=message;}
  function listen(form,handler){
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const button=event.submitter;
      if(button)button.disabled=true;
      try{await handler(form);}
      catch(error){setStatus(form,error.message);}
      finally{if(button)button.disabled=false;}
    });
  }
  function businessSection(business){
    return '<details class="legal-admin-section"><summary>'+tr('Coordonnées et vérification','Business identity and verification')+
      '</summary><p>'+esc(business.confirmation?tr('Confirmé le ','Confirmed on ')+business.confirmation.at:
        tr('Vérification du propriétaire requise.','Owner verification required.'))+'</p><form data-business><div class="legal-admin-grid">'+
      Object.entries(labels).map(([key,label])=>control(tr(...label),key,business[key],['email','privacyEmail'].includes(key)?'email':'text')).join('')+
      '</div>'+control(tr('Référence de vérification','Verification reference'),'evidence',business.confirmation?.evidence)+
      '<label><input type="checkbox" name="confirm" '+(business.confirmation?'checked':'')+'>'+tr('Confirmer les renseignements','Confirm business information')+'</label>'+
      action(tr('Enregistrer','Save'))+'<p role="status"></p></form></details>';
  }
  function editor(hostNode,model,key,imported){
    const draft=model.drafts[key];
    const versions=model.versions[key]||[];
    const last=versions.at(-1);
    const content=imported||draft?.locales||last?.locales||Object.fromEntries(['fr','en'].map(lang=>[lang,{title:model.documents[key][lang],sections:[{heading:'',body:''}]}]));
    hostNode.innerHTML='<form data-draft><div class="legal-admin-grid">'+['fr','en'].map(lang=>
      '<fieldset class="legal-admin-fieldset" data-lang="'+lang+'"><legend>'+lang.toUpperCase()+'</legend>'+
      control(tr('Titre','Title'),'title',content[lang].title,'text',true)+
      '<div data-sections></div><button type="button" class="btn btn-ghost btn-sm" data-add>'+tr('Ajouter une section','Add section')+
      '</button></fieldset>').join('')+'</div><div class="agreement-tools">'+action(tr('Enregistrer le brouillon','Save draft'))+
      '<button type="button" class="btn btn-ghost btn-sm" data-preview>'+tr('Aperçu','Preview')+'</button></div><p role="status"></p></form>'+
      '<label>'+tr('Importer le document sélectionné depuis un fichier de brouillons','Import the selected document from a draft file')+
      '<input type="file" accept="application/json,.json" data-draft-file></label>'+
      '<div class="legal-admin-preview" hidden></div><h4>'+tr('Versions publiées','Published versions')+'</h4><ul>'+
      versions.slice().reverse().map(version=>'<li><button type="button" class="btn btn-ghost btn-sm" data-version="'+esc(version.id)+'">'+esc(version.effectiveDate+' · '+version.id)+'</button></li>').join('')+
      '</ul>'+(draft?'<form data-publish>'+control(tr('Date d’entrée en vigueur','Effective date'),'effectiveDate','','date',true)+
      control(tr('Référence d’approbation','Approval reference'),'reviewReference','','text',true)+
      '<label><input type="checkbox" name="approve" required>'+tr('J’approuve le texte dans les deux langues.','I approve the text in both languages.')+
      '</label>'+action(tr('Publier cette version','Publish this version'))+'<p role="status"></p></form>':'');
    function read(){
      return Object.fromEntries(Array.from(hostNode.querySelectorAll('[data-lang]'),fieldset=>[fieldset.dataset.lang,{
        title:fieldset.querySelector('[name=title]').value,sections:Array.from(fieldset.querySelectorAll('[data-section]'),row=>({
          heading:row.querySelector('input').value,body:row.querySelector('textarea').value
        }))
      }]));
    }
    function preview(locales){
      const preview=hostNode.querySelector('.legal-admin-preview');
      preview.textContent=['fr','en'].map(lang=>locales[lang].title+'\n\n'+locales[lang].sections.map(section=>section.heading+'\n'+section.body).join('\n\n')).join('\n\n────────\n\n');
      preview.hidden=false;
      preview.scrollIntoView({block:'nearest'});
    }
    for(const fieldset of hostNode.querySelectorAll('[data-lang]')){
      const list=fieldset.querySelector('[data-sections]');
      function add(section={}){
        if(list.children.length>=24)return;
        const row=document.createElement('div');
        row.dataset.section='';
        row.innerHTML=control(tr('Sous-titre','Heading'),'heading',section.heading,'text',true)+
          '<label>'+tr('Texte','Text')+'<textarea rows="4" maxlength="6200" required>'+esc(section.body)+'</textarea></label>'+
          '<button type="button" class="btn btn-ghost btn-sm">'+tr('Retirer la section','Remove section')+'</button>';
        row.querySelector('button').onclick=()=>{if(list.children.length>1)row.remove();};
        list.append(row);
      }
      content[fieldset.dataset.lang].sections.forEach(add);
      fieldset.querySelector('[data-add]').onclick=()=>add();
    }
    const draftForm=hostNode.querySelector('[data-draft]');
    draftForm.querySelector('[data-preview]').onclick=()=>preview(read());
    hostNode.querySelector('[data-draft-file]').onchange=async event=>{
      try{
        const file=event.currentTarget.files[0];
        if(!file||file.size>500000)throw new Error();
        const entry=JSON.parse(await file.text()).documents[key];
        if(!['fr','en'].every(lang=>typeof entry?.[lang]?.title==='string' && Array.isArray(entry[lang].sections) &&
            entry[lang].sections.length&&entry[lang].sections.length<=24&&entry[lang].sections.every(row=>
              typeof row.heading==='string'&&typeof row.body==='string')))throw new Error();
        if(hostNode.contains(draftForm)){
          editor(hostNode,model,key,entry);
          setStatus(hostNode.querySelector('[data-draft]'),tr('Importé pour révision. Enregistrez le brouillon.','Imported for review. Save the draft when ready.'));
        }
      }catch{setStatus(draftForm,tr('Fichier de brouillons invalide.','Invalid draft file.'));}
    };
    listen(draftForm,async form=>{
      const result=await (await api('/drafts/'+key,'PUT',{revision:draft?.revision||null,locales:read()})).json();
      model.drafts[key]=result;
      editor(hostNode,model,key);
      setStatus(hostNode.querySelector('[data-draft]'),tr('Brouillon enregistré.','Draft saved.'));
    });
    for(const button of hostNode.querySelectorAll('[data-version]'))button.onclick=()=>preview(versions.find(v=>v.id===button.dataset.version).locales);
    const publish=hostNode.querySelector('[data-publish]');
    if(publish)listen(publish,async form=>{
      const version=await (await api('/publish/'+key,'POST',{revision:draft.revision,...jsonForm(form)})).json();
      (model.versions[key]||=[]).push(version);
      delete model.drafts[key];
      editor(hostNode,model,key);
      setStatus(hostNode.querySelector('[data-draft]'),tr('Version publiée.','Version published.'));
    });
  }
  const statuses=[['open',['Ouverte','Open']],['review',['En examen','In review']],['verified',['Identité vérifiée','Identity verified']],
    ['retention-review',['Conservation à examiner','Retention review']],['closed',['Fermée','Closed']]];
  const incidentActions=[['containment',['Endiguement','Containment']],['risk-assessment',['Évaluation du risque','Risk assessment']],
    ['notice',['Avis aux personnes','Individual notice']],['reported',['Signalement','Reported']],['closed',['Fermé','Closed']]];
  const displayOptions=(list,current)=>options(list.map(([name,translations])=>[name,tr(...translations)]),current);
  function privacyCards(records,kind){
    const incident=kind==='incidents';
    return records.map(record=>'<details class="legal-admin-section"><summary>'+esc((incident?record.summary:record.type+' · '+record.email)+' · '+record.at.slice(0,10))+'</summary>'+
      '<p>'+esc(incident?record.scope:record.message)+'</p><small>'+esc(record.id)+'</small>'+
      (record.history||[]).map(row=>'<p>'+esc(row.at+' · '+(row.action||row.status)+' · '+(row.note||row.evidence))+'</p>').join('')+
      '<form data-case="'+record.id+'"><label>'+tr('Action','Action')+'<select name="'+(incident?'action':'status')+'">'+
      displayOptions(incident?incidentActions:statuses,record.status)+'</select></label>'+
      control(tr('Justification','Supporting note'),'note','','text',true)+action(tr('Mettre à jour','Update'))+
      (!incident&&record.identityVerifiedAt?'<button class="btn btn-ghost btn-sm" data-export type="button">'+tr('Télécharger pour examen interne','Download for internal review')+'</button>':'')+
      '<p role="status"></p></form></details>').join('');
  }
  function wireCases(section,kind){
    for(const form of section.querySelectorAll('[data-case]')){
      const url='/'+kind+'/'+form.dataset.case;
      listen(form,async node=>{await api(url,'PATCH',jsonForm(node));await open(kind);});
      form.querySelector('[data-export]')?.addEventListener('click',async()=>{
        try{window.ArtyAgreements.saveBlob(await (await api(url+'/export','POST',{})).blob(),'arty-privacy-review.json');}
        catch(error){setStatus(form,error.message);}
      });
    }
  }
  async function open(expand){
    const node=host();
    if(!node||currentUser?.role!=='admin')return;
    const id=Symbol();
    openRequest=id;
    node.textContent=tr('Chargement…','Loading…');
    try{
      const [model,rows]=await Promise.all([api('').then(res=>res.json()),api('/agreements').then(res=>res.json())]);
      if(openRequest!==id||currentUser?.role!=='admin')return;
      node.innerHTML='<h3>'+tr('Documents juridiques et confidentialité','Legal & Compliance')+'</h3>'+businessSection(model.business)+
        '<section class="legal-admin-section"><h4>'+tr('Politiques et conditions','Policies and terms')+'</h4>'+
        '<label>'+tr('Document','Document')+'<select data-document>'+options(Object.entries(model.documents).map(([key,labels])=>[key,labels[en()?'en':'fr']]))+
        '</select></label><div data-editor></div></section>'+
        '<details class="legal-admin-section"><summary>'+tr('Contrats et acceptations','Agreements and acceptances')+'</summary><ul>'+
        rows.map((row,index)=>'<li>'+esc(row.reference+' · '+row.acceptedAt+' · '+row.language.toUpperCase()+(row.revision?' · Rev. '+row.revision:''))+
        ' <button type="button" class="btn btn-ghost btn-sm" data-agreement="'+index+'">PDF</button></li>').join('')+'</ul></details>'+
        '<details class="legal-admin-section" data-privacy-cases '+(expand==='requests'?'open':'')+'><summary>'+tr('Demandes de confidentialité','Privacy requests')+
        '</summary>'+privacyCards(model.requests,'requests')+'</details><details class="legal-admin-section" data-incidents '+(expand==='incidents'?'open':'')+'><summary>'+
        tr('Registre des incidents','Confidentiality incident register')+'</summary><form data-new-incident>'+
        control(tr('Résumé','Summary'),'summary','','text',true)+control(tr('Portée','Scope'),'scope','','text',true)+
        control(tr('Découvert le','Discovered on'),'discoveredAt','','datetime-local')+action(tr('Ajouter un incident','Log incident'))+
        '<p role="status"></p></form>'+privacyCards(model.incidents,'incidents')+'</details>';
      const doc=node.querySelector('[data-document]');
      doc.onchange=()=>editor(node.querySelector('[data-editor]'),model,doc.value);
      doc.onchange();
      listen(node.querySelector('[data-business]'),async form=>{
        await api('/business','PUT',jsonForm(form));
        setStatus(form,tr('Renseignements enregistrés.','Business information saved.'));
      });
      listen(node.querySelector('[data-new-incident]'),async form=>{await api('/incidents','POST',jsonForm(form));await open('incidents');});
      wireCases(node.querySelector('[data-privacy-cases]'),'requests');
      wireCases(node.querySelector('[data-incidents]'),'incidents');
      for(const button of node.querySelectorAll('[data-agreement]'))button.onclick=async()=>{
        const {id,type,revision}=rows[Number(button.dataset.agreement)];
        try{
          const res=await api('/agreements/'+type+'/'+encodeURIComponent(id)+(revision?'?revision='+revision:''));
          window.ArtyAgreements.saveBlob(await res.blob(),'arty-agreement.pdf');
        }catch(error){showToast(error.message,'error');}
      };
    }catch(error){if(openRequest===id)node.textContent=error.message;}
  }
  window.ArtyLegalAdmin={open,clear(){openRequest=null;host()?.replaceChildren();}};
})();