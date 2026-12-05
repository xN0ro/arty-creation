(function() {
  'use strict';

  const tr = (fr,en) => I18n.language()==='en' ? en : fr;
  const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const endpoint = '/api/admin/site-content/about';
  const labels = {
    hero:['En-tête','Hero'],story:['Notre histoire','Our story'],mission:['Notre mission','Our mission'],
    experiences:['L’expérience Arty','The Arty experience'],kits:['Kits de peinture','Painting kits'],
    studio:['Studio Arty','Arty Studio'],workshops:['Ateliers publics','Public workshops'],
    privateEvents:['Événements privés','Private events'],behind:['Dans les coulisses','Behind Arty'],
    closing:['Invitation finale','Closing invitation'],home:['Introduction sur l’accueil','Homepage introduction']
  };
  let entry;
  let loading;
  let userId;
  let draftLanguage;
  let generation = 0;

  function title(key) { return tr(...labels[key]); }
  const host = () => document.getElementById('aboutAdminHost');
  const form = () => host()?.querySelector('form');

  async function request(url = endpoint, options = {}) {
    const response = await artyFetch(url,{...options,headers:authH()});
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || tr('Une erreur est survenue.','Something went wrong.')),
      {field:data.field, status:response.status});
    return data;
  }

  function readDraft() {
    const editor = form();
    if (!editor || !entry) return entry?.sections;
    const draft = structuredClone(entry.sections);
    for (const field of editor.elements) {
      if (!field.name) continue;
      const path = field.name.split('.');
      const key = path.pop();
      const parent = path.reduce((object,part)=>object[part],draft);
      parent[key] = field.type === 'checkbox' ? field.checked : field.value;
    }
    return draft;
  }

  function openPanels() {
    return [...(form()?.querySelectorAll('details[open]') || [])].map(detail=>detail.dataset.section);
  }

  function textInput(name, label, value, max, required = true) {
    return `<label>${e(label)}<input name="${e(name)}" value="${e(value)}" maxlength="${max}"${required?' required':''}></label>`;
  }

  function photoInputs(section, item) {
    return item.images.map((image,index)=>`<div class="about-admin-photo">
      ${textInput(section+'.images.'+index,tr('Adresse de la photo','Photo URL') + (item.images.length>1?' '+(index+1):''),image,500,false)}
      <label>${tr('Téléverser une photo','Upload a photo')}
        <input type="file" data-photo="${e(section)}.images.${index}" accept="image/jpeg,image/png,image/webp,image/avif"></label>
    </div>`).join('');
  }

  function languageInputs(key, item, lang) {
    const prefix = key+'.'+lang;
    const localized = item[lang];
    return `<fieldset class="about-admin-language"><legend>${lang==='fr'?'Français':'English'}</legend>
      ${textInput(prefix+'.title',tr('Titre','Title'),localized.title,110)}
      <label>${tr('Description','Description')}<textarea name="${prefix}.description" rows="4" maxlength="1500" required>${e(localized.description)}</textarea></label>
      ${localized.alt.map((alt,index)=>textInput(prefix+'.alt.'+index,tr('Texte de remplacement','Photo alt text')+
        (localized.alt.length>1?' '+(index+1):''),alt,180,false)).join('')}
      ${localized.actions.map((action,index)=>`<div class="about-admin-action">
        ${textInput(prefix+'.actions.'+index+'.label',tr('Libellé du bouton','Button label'),action.label,60)}
        ${textInput(prefix+'.actions.'+index+'.href',tr('Destination','Destination'),action.href,500)}
      </div>`).join('')}
    </fieldset>`;
  }

  function showStatus(message, error = false) {
    const status = host()?.querySelector('[data-about-status]');
    if (status) {
      status.textContent = message;
      status.classList.toggle('about-admin-error',error);
    }
  }

  function render(sections = entry.sections, expanded = ['hero']) {
    draftLanguage = I18n.language();
    host().innerHTML = `<div class="admin-form-card about-admin">
      <header class="admin-form-head"><div><h3>${tr('Page À propos','About Us page')}</h3>
        <p>${tr('Modifiez les deux langues, puis sauvegardez pour publier vos changements.',
          'Edit both languages, then save to publish your changes.')}</p></div></header>
      <form>
        ${Object.entries(sections).map(([key,section])=>`<details data-section="${key}"${expanded.includes(key)?' open':''}>
           <summary>${e(title(key))}</summary><div class="about-admin-fields">
             <label class="about-admin-visible"><input type="checkbox" name="${key}.visible"${section.visible?' checked':''}>
               ${tr('Afficher cette section','Show this section')}</label>
             ${photoInputs(key,section)}
             <div class="about-admin-languages">${languageInputs(key,section,'fr')}${languageInputs(key,section,'en')}</div>
           </div>
         </details>`).join('')}
        <div class="about-admin-controls">
          <button type="submit" class="btn btn-teal">${tr('Sauvegarder la page','Save page')}</button>
          <button type="button" class="btn btn-ghost" data-about-reload>${tr('Recharger la version publiée','Reload published version')}</button>
        </div>
        <p role="status" data-about-status></p>
      </form>
    </div>`;
    const editor = form();
    editor.addEventListener('invalid', event => {
      const accordion = event.target.closest('details');
      if (accordion) accordion.open = true;
    },true);
    editor.addEventListener('submit',save);
    editor.addEventListener('change',event=>{
      if (event.target.matches('[data-photo]')) upload(event.target);
    });
    editor.querySelector('[data-about-reload]').onclick = () => {
      if (JSON.stringify(readDraft()) === JSON.stringify(entry.sections) ||
        confirm(tr('Abandonner les modifications en cours?','Discard unsaved changes?'))) open(true);
    };
  }

  async function save(event) {
    event.preventDefault();
    const editor = event.currentTarget;
    const submit = editor.querySelector('button[type=submit]');
    const sections = readDraft();
    const expanded = openPanels();
    submit.disabled = true;
    showStatus(tr('Sauvegarde en cours…','Saving…'));
    try {
      entry = await request(endpoint,{method:'PUT',body:JSON.stringify({sections,revision:entry.revision})});
      render(entry.sections,expanded);
      showStatus(tr('Page publiée.','Page published.'));
      document.querySelector('#homeAboutTeaser [data-about-language]')?.removeAttribute('data-about-language');
      if (window.__ARTY_MARKETING_LANDING__) delete window.__ARTY_MARKETING_LANDING__.aboutTeasers;
    } catch (error) {
      const field = editor.elements.namedItem(error.field);
      if (field instanceof HTMLElement) {
        field.closest('details').open = true;
        field.focus();
      }
      showStatus(error.message,true);
    } finally {
      submit.disabled = false;
    }
  }

  async function upload(input) {
    const file = input.files[0];
    if (!file) return;
    const urlField = form().elements.namedItem(input.dataset.photo);
    const submit = form().querySelector('button[type=submit]');
    if (file.size > 10*1024*1024) {
      showStatus(tr('Choisissez une photo de 10 Mo ou moins.','Choose a photo of 10 MB or less.'),true);
      input.value = '';
      return;
    }
    input.disabled = true;
    submit.disabled = true;
    showStatus(tr('Téléversement en cours…','Uploading photo…'));
    try {
      const dataUrl = await readAdminImageFile(file);
      const result = await request(endpoint+'/photos',{method:'POST',body:JSON.stringify({dataUrl,fileName:file.name})});
      urlField.value = result.url;
      showStatus(tr('Photo ajoutée. Sauvegardez la page pour la publier.','Photo added. Save the page to publish it.'));
    } catch (error) {
      showStatus(error.message,true);
    } finally {
      input.disabled = false;
      input.value = '';
      submit.disabled = Boolean(form()?.querySelector('input[type=file]:disabled'));
    }
  }

  async function open(reload = false) {
    if (!host()) return;
    if (currentUser?.id !== userId) {
      entry = undefined;
      loading = undefined;
      userId = currentUser?.id;
      generation += 1;
      host().replaceChildren();
    }
    if (entry && !reload) {
      if (!form() || draftLanguage !== I18n.language()) render(readDraft(),openPanels());
      return;
    }
    if (loading) return;
    const version = generation;
    host().innerHTML = `<div class="admin-form-card" role="status">${tr('Chargement de la page À propos…','Loading the About page…')}</div>`;
    loading = request();
    try {
      const result = await loading;
      if (version !== generation) return;
      entry = result;
      render();
    } catch (error) {
      if (version !== generation) return;
      host().innerHTML = `<div class="admin-form-card"><p role="alert">${e(error.message)}</p>
        <button type="button" class="btn btn-ghost">${tr('Réessayer','Try again')}</button></div>`;
      host().querySelector('button').onclick = () => open(true);
    } finally {
      if (version === generation) loading = undefined;
    }
  }

  window.ArtyAboutAdmin = {open};
})();
