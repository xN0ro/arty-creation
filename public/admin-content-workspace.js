/* Phase 5 website content and marketing ownership. Preserve canonical editors and data. */
(()=>{
'use strict';
const shared={marketing:'adminMarketingPanel',campaignLinks:'adminMarketingPanel',seo:'adminMarketingPanel',tracking:'adminMarketingPanel',featured:'adminFeaturedPanel',gallery:'adminGalleryPanel',reviews:'adminReviewsPanel',emailCampaigns:'adminReviewsPanel'};
const panelFor=key=>shared[key]||'';
if(typeof module==='object'&&module.exports){module.exports={panelFor};return;}
const T=(fr,en)=>I18n.language()==='en'?en:fr;
const by=id=>document.getElementById(id);
const add=(tag,parent,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;parent?.append(n);return n;};
const tracked=new Set(['seo','tracking','announcement','featured','commerce','bundleDeals']);
let dirty=new Set(),saving=false;
function markSaved(key){dirty.delete(key);}
function setSaving(value){saving=Boolean(value);}
function reset(){dirty.clear();saving=false;}
function canLeave(key){
  if(saving){showToast(T('Enregistrement en cours.','Save in progress.'),'error');return false;}
  if(['reviews','emailCampaigns'].includes(key)&&window.ArtyPostEventAdmin&&!window.ArtyPostEventAdmin.canLeave())return false;
  if(dirty.has(key)&&!confirm(T('Abandonner les modifications non enregistrées ?','Discard unsaved changes?')))return false;
  dirty.delete(key);return true;
}
function noteInput(event){
  const key=window.ARTYWebsiteAdmin?.activeKey();
  if(!tracked.has(key)||!event.target.closest('#page-admin')||event.target.type==='search'||event.target.dataset.contentFilter!==undefined)return;
  if(!event.target.matches('input,textarea,select'))return;
  const scope={seo:'#adminMarketingPanel',tracking:'#adminMarketingPanel',announcement:'#adminAnnouncementPanel',featured:'#adminFeaturedPanel',commerce:'#adminCommercePanel',bundleDeals:'#adminBundleDealsPanel'}[key];
  if(event.target.closest(scope))dirty.add(key);
}
document.getElementById('page-admin')?.addEventListener('input',noteInput);
document.getElementById('page-admin')?.addEventListener('change',noteInput);
window.addEventListener('beforeunload',event=>{if((saving||dirty.size)&&location.hash==='#/admin'){event.preventDefault();event.returnValue='';}});
function search(parent,placeholder,items,text){
  const tool=add('div',null,null,'arty-content-search');parent.prepend(tool);
  const input=add('input',tool);input.type='search';input.placeholder=placeholder;input.setAttribute('aria-label',placeholder);input.dataset.contentFilter='1';
  const count=add('span',tool);count.setAttribute('role','status');
  const paint=()=>{const needle=input.value.trim().toLowerCase();let n=0;for(const item of items()){item.hidden=Boolean(needle&&!String(text(item)).toLowerCase().includes(needle));if(!item.hidden)n++;}count.textContent=n+' '+T('résultat(s)','result(s)');};
  input.addEventListener('input',paint);paint();
}
function decorateMarketing(panel,view){
  panel.dataset.marketingView=view;
  if(view==='all')return;
  const heading=panel.querySelector('.marketing-admin-head');if(heading)heading.hidden=true;
  for(const item of panel.querySelectorAll('[data-marketing-area]'))item.hidden=item.dataset.marketingArea!==view;
  const grid=panel.querySelector('.marketing-admin-grid');if(grid)grid.hidden=!['seo','tracking'].includes(view);
  const save=panel.querySelector('.marketing-admin-save');if(save)save.hidden=view==='campaignLinks';
  if(view==='seo'){
    const section=panel.querySelector('[data-marketing-area="seo"] .marketing-page-group')?.closest('section');
    if(section)search(section,T('Rechercher une page…','Search pages…'),()=>section.querySelectorAll('[data-marketing-page]'),item=>item.querySelector('summary')?.textContent||'');
  }
}
async function loadMarketing(key){
  const panel=by('adminMarketingPanel');if(!panel)throw Error('Marketing panel unavailable');
  if(key==='marketing'){
    panel.dataset.marketingView='analytics';panel.replaceChildren();
    const header=add('div',panel,null,'arty-content-heading');
    add('h3',header,T('Performance du site','Website performance'));
    add('p',header,T('Trafic, conversions et attribution des campagnes. Les opérations financières sont gérées dans le CRM.','Traffic, conversions and campaign attribution. Financial operations are managed in CRM.'));
    if(!window.ARTYMarketingInsights)throw Error('Analytics unavailable');
    await window.ARTYMarketingInsights.mount(panel);
  }else await window.renderAdminMarketing(key);
}
function enhanceFeatured(panel){
  const host=panel.querySelector('.admin-home-favorites-panel');if(!host)return;
  search(host,T('Rechercher un produit…','Search products…'),()=>host.querySelectorAll('.admin-home-favorite-card'),item=>item.textContent);
}
function enhanceCommerce(panel){
  const host=panel.querySelector('.commerce-overrides');if(!host)return;
  search(host,T('Rechercher un produit…','Search products…'),()=>host.querySelectorAll('.commerce-override-row'),item=>item.textContent);
}
window.ARTYAdminContent={panelFor,loadMarketing,decorateMarketing,enhanceFeatured,enhanceCommerce,canLeave,markSaved,setSaving,reset};
})();
