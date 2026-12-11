'use strict';

const fs = require('node:fs');
const path = require('node:path');
const defaults = require('./about-content.json');

const pathByLanguage = { fr:'/a-propos', en:'/en/about' };
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const local = (language, fr, en) => language === 'en' ? en : fr;

// Code-owned bilingual content. Old database drafts must never override it.
function staticAboutSections(){
  const sections = Object.fromEntries(Object.entries(defaults).map(([key,value])=>[key,{
    visible:true,images:[...value.images],
    fr:{...value.fr,alt:[...(value.fr.alt||[])],actions:(value.fr.actions||[]).map(row=>({...row}))},
    en:{...value.en,alt:[...(value.en.alt||[])],actions:(value.en.actions||[]).map(row=>({...row}))}
  }]));
  // The supplied portrait is a checked-in static asset. Do not show a broken
  // image or revert to the homepage photo while the asset is absent.
  if(!fs.existsSync(path.join(__dirname,'public','about-media','naira-portrait.webp')))sections.hero.images[0]='';
  return sections;
}
const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 12h15m-6-6 6 6-6 6"/></svg>';

function actions(copy, className = 'about-text-link') {
  return copy.actions.map((action,i) => '<a class="'+className+(i ? ' about-secondary' : '')+'" href="'+escape(action.href)+'">'+escape(action.label)+arrow+'</a>').join('');
}

function paragraphs(copy) {
  return copy.description.split(/\n\s*\n/).map(text=>'<p>'+escape(text)+'</p>').join('');
}

function photo(section, i, lang, priority = false, sizes = '(max-width: 720px) 90vw, 44vw') {
  const original = section.images[i];
  if (!original) return '';
  const portrait = original === '/about-media/naira-portrait.webp';
  const sources = !portrait && original.startsWith('/about-media/') ? original.replace(/\.webp$/, '-480.webp') + ' 480w, ' + original + ' 1200w' : '';
  return '<figure class="about-photo"><img src="'+escape(original)+'"'+(sources?' srcset="'+escape(sources)+'" sizes="'+escape(sizes)+'"':'')+
    ' alt="'+escape(section[lang].alt[i])+'" '+(portrait?'width="1000" height="1159"':'width="1200" height="900"')+' decoding="async" '+
    (priority?'fetchpriority="high"':'loading="lazy"')+'></figure>';
}

function renderAbout(sections, lang) {
  const { hero, story, mission, vision, experiences, behind, closing } = sections;
  const title = local(lang,'À propos de nous','About Us');
  const founder=local(lang,'Fondatrice de Création Arty','Founder of Creation Arty');
  const portrait=photo(hero,0,lang,true,'(max-width: 780px) 90vw, 42vw');
  const signature='<div class="about-signature"><strong>Naira Berujanyan</strong><span>'+founder+'</span></div>';
  const lead = hero.visible ? '<header class="about-hero about-wrap"><div class="about-hero-copy"><p class="about-eyebrow">'+title+'</p><h1>'+
    escape(hero[lang].title)+'</h1>'+paragraphs(hero[lang])+signature+'</div>'+
    (portrait?'<div class="about-portrait">'+portrait+'</div>':'')+'</header>' :
    '<h1 class="about-wrap about-short-heading">'+title+'</h1>';
  const storyMarkup = story.visible ? '<section class="about-story about-wrap" data-about-reveal><div class="about-story-copy"><h2>'+
    escape(story[lang].title)+'</h2>'+paragraphs(story[lang])+'</div>'+photo(story,0,lang)+'</section>' : '';

  function experiencePair(index, keys) {
    const visible = keys.filter(key=>sections[key].visible);
    if (!visible.length) return '';
    const content = visible.map(key=>{
      const copy = sections[key][lang];
      return '<article class="about-offering"><h3>'+escape(copy.title)+'</h3>'+paragraphs(copy)+actions(copy)+'</article>';
    }).join('');
    return '<div class="about-experience-pair">'+photo(experiences,index,lang)+'<div class="about-offerings">'+content+'</div></div>';
  }
  const experienceMarkup = experiences.visible ?
    '<section class="about-experiences about-wrap" data-about-reveal><header><h2>'+escape(experiences[lang].title)+'</h2>'+
    paragraphs(experiences[lang])+'</header><div class="about-experience-grid">'+experiencePair(0,['kits','studio'])+
    experiencePair(1,['workshops','privateEvents'])+'</div></section>' : '';
  const quoteMarkup = vision.visible ? '<aside class="about-founder-quote about-wrap" data-about-reveal><h2>'+
    escape(vision[lang].title)+'</h2><blockquote>'+paragraphs(vision[lang])+'</blockquote>'+signature+'</aside>' : '';
  const missionMarkup = mission.visible ? '<section class="about-mission about-wrap" data-about-reveal><div class="about-mission-inner"><span class="about-mission-mark" aria-hidden="true">✦</span><div><h2>'+
    escape(mission[lang].title)+'</h2>'+paragraphs(mission[lang])+'</div></div></section>' : '';
  const behindImages = behind.images.map((_,i)=>photo(behind,i,lang,false,'(max-width: 560px) 86vw, 30vw')).join('');
  const behindMarkup = behind.visible ? '<section class="about-behind" data-about-reveal><div class="about-wrap"><header><h2>'+
    escape(behind[lang].title)+'</h2>'+paragraphs(behind[lang])+'</header>'+(behindImages?'<div class="about-behind-images">'+behindImages+'</div>':'')+'</div></section>' : '';
  const closingMarkup = closing.visible ? '<section class="about-closing about-wrap" data-about-reveal><div><h2>'+
    escape(closing[lang].title)+'</h2>'+paragraphs(closing[lang])+'</div><div class="about-actions">'+actions(closing[lang],'about-button')+'</div></section>' : '';
  return '<div class="about-page about-founder-edition" lang="'+lang+'" translate="no">'+lead+storyMarkup+experienceMarkup+quoteMarkup+missionMarkup+behindMarkup+closingMarkup+'</div>';
}

function renderTeaser(sections, lang) {
  const teaser = sections.home;
  const content = teaser[lang];
  return '<div data-about-language="'+lang+'" translate="no">'+(teaser.visible ?
    '<section class="about-teaser"><div><h2>'+escape(content.title)+'</h2>'+paragraphs(content)+'</div>'+actions(content,'about-button')+'</section>' : '')+'</div>';
}

module.exports = { staticAboutSections, pathByLanguage, renderAbout, renderTeaser };
