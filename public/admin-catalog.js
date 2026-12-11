/* Catalog editors and stock workspace. Retains canonical product/template APIs. */
(()=>{
'use strict';
const T=(fr,en)=>I18n.language()==='en'?en:fr;
const by=id=>document.getElementById(id);
const node=(tag,parent,cls='',text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);parent?.append(n);return n;};
const button=(parent,label,action,cls='pm-button')=>{const b=node('button',parent,cls,label);b.type='button';b.addEventListener('click',action);return b;};
const key=value=>String(value??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
let dirty=false,inventory=[],inventoryQuery='',inventoryStatus='',inventorySort='name',categoryQuery='',categoryType='',inventoryBusy=false;
const markDirty=()=>{dirty=true;};
const markSaved=()=>{dirty=false;};
function canLeave(){
  if(inventoryBusy||window.ARTYStudioAdmin?.saving()||document.querySelector('#adminKitsPanel .admin-product-editor:not([hidden]) #aKitImageUpload:disabled')||document.querySelector('#adminCategoriesPanel #categoryFormCard:not([hidden]) #aCatImageUpload:disabled')||document.querySelector('#adminStudioPanel input[type=file]:disabled')){showToast(T('Une opération est en cours.','An operation is in progress.'),'error');return false;}
  if(dirty&&!confirm(T('Abandonner les modifications non enregistrées ?','Discard unsaved changes?')))return false;
  dirty=false;return true;
}
function reset(){dirty=false;inventory=[];}
document.getElementById('page-admin')?.addEventListener('input',event=>{
  if(event.target.closest('.admin-product-editor,#categoryFormCard,.studio-admin-editor'))markDirty();
});
document.getElementById('page-admin')?.addEventListener('change',event=>{
  if(event.target.closest('.admin-product-editor,#categoryFormCard,.studio-admin-editor'))markDirty();
});
window.addEventListener('beforeunload',event=>{if(dirty&&location.hash==='#/admin'){event.preventDefault();event.returnValue='';}});
function showList(panel,editor,show){
  panel.classList.toggle('catalog-editing',!show);
  for(const child of panel.children)if(child!==editor&&child.tagName!=='DIALOG')child.hidden=!show;
  editor.hidden=show;
}
function prepareEditor(editor,items){
  editor.querySelector('.catalog-editor-nav')?.remove();
  const header=editor.querySelector('.admin-form-head')||editor.querySelector('h3');
  const nav=node('nav',null,'catalog-editor-nav');nav.setAttribute('aria-label',T('Sections du dossier','Record sections'));nav.setAttribute('translate','no');
  header.after(nav);
  for(const [selector,fr,en] of items){
    button(nav,T(fr,en),()=>{const section=editor.querySelector(selector);if(section)section.scrollIntoView({block:'start',behavior:'smooth'});});
  }
}
function openProduct(editor){
  const panel=by('adminKitsPanel');if(!editor||!panel)return;
  dirty=false;showList(panel,editor,false);
  const sections=editor.querySelectorAll(':scope > .admin-product-section');
  if(sections.length>=5){sections[1]?.classList.add('catalog-main-details');sections[2]?.classList.add('catalog-photo-details');sections[3]?.classList.add('catalog-included-details');}
  prepareEditor(editor,[['.catalog-main-details','Informations','Details'],['.catalog-photo-details','Photos','Photos'],['.catalog-included-details','Contenu du kit','Kit contents'],['[data-linked-settings]','Modèle partagé','Shared template'],['#pmSizeFields','Formats','Sizes'],['#pmAddonFields','Options','Add-ons'],['.shop-product-admin-facts','Fiche technique','Product facts'],['#english-kits','Anglais','English']]);
  editor.scrollIntoView({block:'start'});editor.querySelector('#aKitName')?.focus({preventScroll:true});
}
function closeProduct(editor){if(!editor||!canLeave())return;showList(by('adminKitsPanel'),editor,true);by('adminKitsPanel').scrollIntoView({block:'start'});}
async function request(path,options={}){
  const response=await artyFetch(path,{...options,headers:authH(),cache:'no-store'});
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(Error(data?.error||T('Chargement impossible','Could not load data')),{status:response.status});
  return data;
}
async function loadCategories(){
  const data=await request('/api/admin/categories');
  if(!Array.isArray(data))throw Error('Invalid category list');
  allCategories=data;
}
function decorateCategories(){
  const panel=by('adminCategoriesPanel'),editor=by('categoryFormCard');if(!panel||!editor)return;
  panel.querySelector('.catalog-category-list')?.remove();const table=panel.querySelector('.admin-table-wrap');
  if(!table)return;
  const list=node('section',null,'catalog-category-list admin-form-card');
  list.setAttribute('translate','no');
  const header=node('div',list,'catalog-section-head');const intro=node('div',header);
  node('h3',intro,'',T('Catégories du catalogue','Catalog categories'));node('p',intro,'',T('Organisez les collections et les offres du site.','Organize the website’s collections and offerings.'));
  button(header,T('Ajouter une catégorie','Add category'),()=>{resetCatForm();openCategory();},'pm-button pm-primary');
  const tools=node('div',list,'catalog-filters');
  const search=node('input',tools);search.type='search';search.placeholder=T('Rechercher une catégorie','Search categories');search.setAttribute('aria-label',search.placeholder);search.value=categoryQuery;
  const types=node('select',tools);types.setAttribute('aria-label',T('Type','Type'));
  for(const [value,label] of [['',T('Tous les types','All types')],['individual',T('Individuel','Individual')],['group',T('Groupe','Group')],['none',T('Autre','Other')]]){const opt=node('option',types,'',label);opt.value=value;}
  types.value=categoryType;
  const grid=node('div',list,'catalog-category-grid');const count=node('p',list,'catalog-results');
  const paint=()=>{
    grid.replaceChildren();const records=allCategories.filter(cat=>(!categoryType||cat.parent===categoryType)&&key([cat.name,cat.translations?.en?.name,I18n.field(cat,'name')].join(' ')).includes(key(categoryQuery)));
    for(const cat of records){
      const card=node('article',grid,'catalog-category-card');
      if(cat.image){const image=node('img',card);image.src=cat.image;image.alt='';image.loading='lazy';}
      else node('div',card,'catalog-image-placeholder',T('Catégorie','Category'));
      const detail=node('div',card,'catalog-category-body');
      node('strong',detail,'',I18n.field(cat,'name'));node('small',detail,'',({individual:T('Individuel','Individual'),group:T('Groupe','Group'),none:T('Autre','Other')})[cat.parent]||cat.parent||'');
      const actions=node('div',detail,'catalog-actions');button(actions,T('Modifier','Edit'),()=>editCat(cat.id));button(actions,T('Supprimer','Delete'),()=>deleteCat(cat.id),'pm-button catalog-danger');
    }
    count.textContent=records.length+' / '+allCategories.length+' '+T('catégories','categories');
    if(!records.length)node('p',grid,'catalog-empty',T('Aucune catégorie trouvée.','No categories found.'));
  };
  search.oninput=()=>{categoryQuery=search.value;paint();};types.onchange=()=>{categoryType=types.value;paint();};
  table.hidden=true;table.classList.add('catalog-legacy-category-table');
  editor.hidden=true;editor.classList.add('catalog-category-editor');
  panel.prepend(list);
  const back=button(editor,T('Retour aux catégories','Back to categories'),()=>{if(canLeave()){editor.hidden=true;list.hidden=false;resetCatForm();}},'pm-button catalog-back');
  editor.prepend(back);paint();dirty=false;
}
function openCategory(){const editor=by('categoryFormCard');if(!editor)return;dirty=false;editor.hidden=false;by('adminCategoriesPanel').querySelector('.catalog-category-list').hidden=true;editor.scrollIntoView({block:'start'});by('aCatName')?.focus({preventScroll:true});}
function filteredInventory(){
 const list=inventory.filter(row=>key([row.id,row.name,row.nameEn].join(' ')).includes(key(inventoryQuery))&&(!inventoryStatus||inventoryStatus==='low'&&row.low||inventoryStatus==='out'&&row.stockQty===0||inventoryStatus==='untracked'&&row.stockQty===null||inventoryStatus==='unavailable'&&!row.available));
 return list.slice().sort((a,b)=>inventorySort==='stock'?(a.stockQty??Infinity)-(b.stockQty??Infinity)||key(a.name).localeCompare(key(b.name)):key(T(a.name,a.nameEn||a.name)).localeCompare(key(T(b.name,b.nameEn||b.name))));
}
const stockLabel=row=>row.stockQty===null?T('Non suivi','Not tracked'):row.stockQty===0?T('Épuisé','Out of stock'):row.low?T('Stock bas','Low stock'):T('En stock','In stock');
const formatName=row=>T(row.name,row.nameEn||row.name);
let invDialog;
function dialog(title){
 invDialog?.remove();invDialog=node('dialog',document.body,'pm-dialog catalog-stock-dialog');invDialog.setAttribute('translate','no');
 const header=node('header',invDialog,'catalog-section-head');node('h3',header,'',title);const close=button(header,T('Fermer','Close'),()=>invDialog.close());
 invDialog.addEventListener('cancel',e=>{if(inventoryBusy)e.preventDefault();});
 invDialog.addEventListener('close',()=>{invDialog?.remove();invDialog=null;},{once:true});
 return {host:invDialog,close};
}
function adjust(row){
 const {host,close}=dialog(formatName(row));
 node('p',host,'catalog-muted',T('Stock actuel : ','Current stock: ')+(row.stockQty??T('Non suivi','Not tracked')));
 const form=node('form',host,'catalog-stock-form');
 const modeLabel=node('label',form,'',T('Action','Action')),mode=node('select',modeLabel);
 for(const [v,l] of [['adjust',T('Ajouter ou retirer','Add or remove')],['set',T('Fixer la quantité','Set quantity')]]){const o=node('option',mode,'',l);o.value=v;}
 if(row.stockQty===null){mode.value='set';mode.disabled=true;}
 const qtyLabel=node('label',form,'',T('Quantité (négative pour retirer)','Quantity (negative to remove)')),qty=node('input',qtyLabel);qty.type='number';qty.step='1';qty.required=true;qty.value='1';
 const reasonLabel=node('label',form,'',T('Motif','Reason')),reason=node('textarea',reasonLabel);reason.required=true;reason.maxLength=300;reason.rows=3;
 const preview=node('p',form,'catalog-stock-preview'),result=node('p',form,'catalog-results');result.setAttribute('role','status');
 const save=button(form,T('Confirmer l’ajustement','Confirm adjustment'),()=>{},'pm-button pm-primary');save.type='submit';
 const calculate=()=>mode.value==='set'?Number(qty.value):(row.stockQty??0)+Number(qty.value);
 const update=()=>{preview.textContent=T('Nouveau stock : ','New stock: ')+calculate()+(!row.manualAvailable&&calculate()>0?T(' · La disponibilité manuelle sera réactivée selon la logique existante.',' · Manual availability will be re-enabled by the existing stock logic.'):'');};mode.onchange=update;qty.oninput=update;update();
 form.onsubmit=async event=>{
   event.preventDefault();if(inventoryBusy)return;const amount=Number(qty.value),after=calculate();
   if(!qty.value||!Number.isSafeInteger(amount)||after<0||after>1000000||mode.value==='adjust'&&!amount||!reason.value.trim()){result.textContent=T('Vérifiez la quantité et le motif.','Check the quantity and reason.');return;}
   if(!confirm(T('Confirmer le stock de ','Confirm stock of ')+after+'?'))return;
   inventoryBusy=true;save.disabled=true;close.disabled=true;qty.disabled=true;reason.disabled=true;mode.disabled=true;result.textContent=T('Enregistrement…','Saving…');
   try{
     await request('/api/admin/kits/'+encodeURIComponent(row.id)+'/inventory',{method:'POST',body:JSON.stringify({mode:mode.value,quantity:amount,reason:reason.value.trim(),expectedStock:row.stockQty,expectedUpdatedAt:row.updatedAt,expectedManualAvailable:row.manualAvailable})});
     host.close();await loadInventory();showToast(T('Stock mis à jour','Stock updated'),'success');
   }catch(error){
     if(!host.isConnected){showToast(T('Stock enregistré. Rechargez la liste pour vérifier.','Stock saved. Reload the list to verify.'),'error');return;}
     result.textContent=error.status===409?T('Le stock a changé. Fermez et actualisez la liste.','Stock changed. Close and refresh the list.'):error.message;
     if(error.status!==409){save.disabled=false;qty.disabled=false;reason.disabled=false;mode.disabled=row.stockQty===null;}
   }finally{inventoryBusy=false;close.disabled=false;}
 };
 host.showModal();
}
async function history(row){
 const {host}=dialog(T('Historique : ','History: ')+formatName(row));const out=node('div',host,'catalog-history',T('Chargement…','Loading…'));host.showModal();
 try{const records=await request('/api/admin/inventory/history?kitId='+encodeURIComponent(row.id));if(!host.isConnected)return;out.replaceChildren();
   for(const move of records){const card=node('article',out,'catalog-history-row');node('strong',card,'',String(move.before??'—')+' → '+String(move.after??'—')+' ('+(move.quantity>0?'+':'')+move.quantity+')');node('span',card,'',move.reason||move.type);node('small',card,'',[move.at?new Date(move.at).toLocaleString(I18n.locale()):'',move.by].filter(Boolean).join(' · '));}
   if(!records.length)node('p',out,'',T('Aucun mouvement enregistré.','No recorded movements.'));
 }catch(error){out.textContent=error.message;}
}
function paintInventory(){
 const panel=by('adminInventoryPanel');panel.replaceChildren();panel.setAttribute('translate','no');
 const summary=node('div',panel,'arty-admin-kpis');
 for(const [label,count] of [[T('Produits','Products'),inventory.length],[T('Stock bas','Low stock'),inventory.filter(r=>r.low).length],[T('Épuisés','Out of stock'),inventory.filter(r=>r.stockQty===0).length],[T('Non suivis','Untracked'),inventory.filter(r=>r.stockQty===null).length]]){const c=node('article',summary,'arty-admin-kpi');node('span',c,'',label);node('strong',c,'',count);}
 const section=node('section',panel,'admin-form-card catalog-inventory');
 const head=node('div',section,'catalog-section-head');const intro=node('div',head);node('h3',intro,'',T('Niveaux de stock','Stock levels'));node('p',intro,'',T('Consultez les disponibilités et les mouvements enregistrés.','Review availability and recorded stock movements.'));
 const refresh=button(head,T('Actualiser','Refresh'),async()=>{refresh.disabled=true;try{await loadInventory();}catch(error){showToast(error.message,'error');}finally{refresh.disabled=false;}});
 const tools=node('div',section,'catalog-filters');
 const search=node('input',tools);search.type='search';search.placeholder=T('Rechercher un produit','Search products');search.setAttribute('aria-label',search.placeholder);search.value=inventoryQuery;
 const status=node('select',tools);status.setAttribute('aria-label',T('État du stock','Stock status'));
 for(const [v,l] of [['',T('Tous les stocks','All stock')],['low',T('Stock bas','Low stock')],['out',T('Épuisé','Out of stock')],['untracked',T('Non suivi','Untracked')],['unavailable',T('Indisponible en boutique','Unavailable in store')]]){const o=node('option',status,'',l);o.value=v;}status.value=inventoryStatus;
 const sort=node('select',tools);sort.setAttribute('aria-label',T('Tri','Sort'));for(const [v,l] of [['name',T('Nom','Name')],['stock',T('Quantité croissante','Quantity ascending')]]){const o=node('option',sort,'',l);o.value=v;}sort.value=inventorySort;
 const wrap=node('div',section,'catalog-table-scroll'),table=node('table',wrap,'admin-table catalog-stock-table'),headrow=node('tr',node('thead',table));
 for(const l of [T('Produit','Product'),T('Quantité','Quantity'),T('Seuil bas','Low threshold'),T('État du stock','Stock state'),T('Boutique','Storefront'),T('Actions','Actions')])node('th',headrow,'',l).scope='col';
 const body=node('tbody',table),count=node('p',section,'catalog-results');
 const paint=()=>{
  body.replaceChildren();const records=filteredInventory();
  for(const row of records){const tr=node('tr',body);const name=node('td',tr);node('strong',name,'',formatName(row));node('small',name,'catalog-muted','#'+row.id);
    node('td',tr,'',row.stockQty??'—');node('td',tr,'',row.threshold);
    const state=node('td',tr);node('span',state,'catalog-stock-status '+(row.stockQty===0?'out':row.low?'low':''),stockLabel(row));
    node('td',tr,'',row.available?T('Disponible','Available'):T('Indisponible','Unavailable'));
    const actions=node('div',node('td',tr),'catalog-actions');button(actions,T('Ajuster','Adjust'),()=>adjust(row));button(actions,T('Historique','History'),()=>void history(row));
  }
  if(!records.length){const cell=node('td',node('tr',body),'catalog-empty',T('Aucun produit trouvé.','No products found.'));cell.colSpan=6;}
  count.textContent=records.length+' / '+inventory.length+' '+T('produits','products');
 };
 search.oninput=()=>{inventoryQuery=search.value;paint();};status.onchange=()=>{inventoryStatus=status.value;paint();};sort.onchange=()=>{inventorySort=sort.value;paint();};paint();
}
async function loadInventory(){const records=await request('/api/admin/inventory/workspace');if(!Array.isArray(records))throw Error('Invalid inventory response');inventory=records;paintInventory();}
const baseCategories=window.renderAdminCategories;window.renderAdminCategories=function(...args){const result=baseCategories.apply(this,args);decorateCategories();return result;};
const baseEdit=window.editCat;window.editCat=function(...args){if(!canLeave())return;const result=baseEdit.apply(this,args);openCategory();return result;};
const baseSave=window.saveCat;window.saveCat=async function(...args){const result=await baseSave.apply(this,args);if(by('categoryFormCard')?.hidden)markSaved();return result;};
const baseReset=window.resetCatForm;window.resetCatForm=function(...args){const result=baseReset.apply(this,args);markSaved();return result;};
window.ARTYAdminCatalog={loadCategories,loadInventory,openProduct,closeProduct,canLeave,markDirty,markSaved,reset};
})();
