(function() {
  'use strict';

  const disclosure = document.getElementById('discoverNavigation');
  const trigger = disclosure?.querySelector('summary');
  function closeMenu(restoreFocus = false) {
    if (!disclosure?.open) return false;
    disclosure.open = false;
    if (restoreFocus) trigger.focus();
    return true;
  }

  function setCurrent(route) {
    const link = disclosure?.querySelector('[data-about-link]');
    if (route === '#/about') link?.setAttribute('aria-current','page');
    else link?.removeAttribute('aria-current');
    disclosure?.toggleAttribute('data-current',route === '#/about' || /^#\/contact(?:\?|$)|^#contact$/.test(route));
  }

  if (disclosure) {
    document.addEventListener('pointerdown', event => {
      if (!disclosure.contains(event.target)) closeMenu();
    });
    disclosure.addEventListener('focusout', event => {
      if (event.relatedTarget && !disclosure.contains(event.relatedTarget)) closeMenu();
    });
    disclosure.addEventListener('click', event => {
      if (event.target.closest('a')) closeMenu();
    });
    disclosure.addEventListener('keydown', event => {
      if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
      const links = [...disclosure.querySelectorAll('a')];
      const current = links.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 :
        event.key === 'ArrowDown' ? (current + 1) % links.length :
        current <= 0 ? links.length - 1 : current - 1;
      event.preventDefault();
      disclosure.open = true;
      links[next]?.focus();
    });
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !disclosure.open) return;
      if (disclosure.contains(document.activeElement)) {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      } else {
        closeMenu();
      }
    },true);
  }

  let pendingLanguage;
  async function refreshTeaser() {
    const host = document.getElementById('homeAboutTeaser');
    const language = I18n.language();
    if (!host || host.firstElementChild?.dataset.aboutLanguage === language || pendingLanguage === language) return;
    const rendered = window.__ARTY_MARKETING_LANDING__?.aboutTeasers?.[language];
    if (rendered) {
      host.innerHTML = rendered;
      return;
    }
    pendingLanguage = language;
    try {
      const response = await artyFetch('/api/site-content/about/teaser');
      if (!response.ok) return;
      const data = await response.json();
      if (language === I18n.language()) host.innerHTML = data.html;
    } catch {
      // Keep the last successfully loaded introduction.
    } finally {
      if (pendingLanguage === language) pendingLanguage = undefined;
    }
  }

  const animated = new WeakSet();
  function observe() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        if (animated.has(entry.target)) continue;
        animated.add(entry.target);
        entry.target.animate([{opacity:.45,transform:'translateY(12px)'},{opacity:1,transform:'translateY(0)'}],
          {duration:430,easing:'ease-out'});
      }
    },{threshold:.08});
    document.querySelectorAll('[data-about-reveal]').forEach(element=>{ if (!animated.has(element)) observer.observe(element); });
  }

  window.ArtyAbout = {closeMenu,setCurrent,refreshTeaser,observe};
})();
