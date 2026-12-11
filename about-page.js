'use strict';

const defaults = require('./about-content.json');
const contentVersion='founder-story-20261211';

const pathByLanguage = { fr:'/a-propos', en:'/en/about' };
const mainSections = ['hero', 'story', 'mission', 'vision', 'experiences', 'behind', 'closing'];
const offerings = ['kits', 'studio', 'workshops', 'privateEvents'];
const languages = ['fr', 'en'];
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const local = (language, fr, en) => language === 'en' ? en : fr;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

class AboutContentError extends Error {
  constructor(code, field) {
    super(code);
    this.field = field;
  }
}

function safeUrl(value, image = false) {
  const url = value.trim();
  if (image && !url) return '';
  if (/[\u0000-\u0020\u007f\\]/.test(url) || url.length > 500) return null;
  if (url.startsWith('/') && !url.startsWith('//')) {
    if (!image || /^\/(?:uploads|about-media)\/[a-z0-9_.-]+\.(?:avif|jpe?g|png|webp)$/i.test(url)) return url;
    return null;
  }
  if (!url.startsWith('https://')) return null;
  try {
    const parsed = new URL(url);
    return parsed.username || parsed.password ? null : parsed.href;
  } catch {
    return null;
  }
}

function normalizeAboutSections(value, strict = false) {
  function validated(raw, fallback, limit, field, check = null, optional = false) {
    if (typeof raw === 'string') {
      const text = raw.trim();
      if ((text || optional) && text.length <= limit) {
        const result = check ? check(text) : text;
        if (result !== null) return result;
      }
    }
    if (strict) throw new AboutContentError(check ? 'invalidUrl' : 'invalidText', field);
    return fallback;
  }

  const sections = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const input = object(value?.[key]) ? value[key] : {};
    if (strict && typeof input.visible !== 'boolean') throw new AboutContentError('invalidVisibility', key);
    const section = { visible:input.visible !== false };
    section.images = fallback.images.map((image,i) => validated(input.images?.[i],image,500,key+'.images.'+i,src=>safeUrl(src,true),true));
    for (const lang of languages) {
      const text = input[lang];
      const original = fallback[lang];
      const prefix = key+'.'+lang;
      section[lang] = {
        title:validated(text?.title,original.title,110,prefix+'.title'),
        description:validated(text?.description,original.description,1500,prefix+'.description'),
        alt:(original.alt || []).map((item,i)=>validated(text?.alt?.[i],item,180,prefix+'.alt.'+i,null,true)),
        actions:(original.actions || []).map((action,i)=>({
          label:validated(text?.actions?.[i]?.label,action.label,60,prefix+'.actions.'+i+'.label'),
          href:validated(text?.actions?.[i]?.href,action.href,500,prefix+'.actions.'+i+'.href',safeUrl)
        }))
      };
    }
    sections[key] = section;
  }
  if (strict && !mainSections.some(key => sections[key].visible && (key !== 'experiences' || offerings.some(item => sections[item].visible)))) {
    throw new AboutContentError('noSections', '');
  }
  return sections;
}

// The requested replacement is a new edition, not a patch to possibly
// stale saved copy. Keep the independent homepage teaser unchanged.
function currentAboutSections(entry){
  if(entry?.contentVersion===contentVersion)return normalizeAboutSections(entry.sections);
  return normalizeAboutSections(entry?.sections?.home?{home:entry.sections.home}:undefined);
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
  const sources = original.startsWith('/about-media/') ? original.replace(/\.webp$/, '-480.webp') + ' 480w, ' + original + ' 1200w' :
    original.startsWith('/uploads/') ? original+'?art=480 480w, '+original+'?art=960 960w' : '';
  return '<figure class="about-photo"><img src="'+escape(original)+'"'+(sources?' srcset="'+escape(sources)+'" sizes="'+escape(sizes)+'"':'')+
    ' alt="'+escape(section[lang].alt[i])+'" width="1200" height="900" decoding="async" '+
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

module.exports = { AboutContentError, normalizeAboutSections, currentAboutSections, contentVersion, pathByLanguage, renderAbout, renderTeaser };
