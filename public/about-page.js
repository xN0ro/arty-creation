(function() {
  'use strict';

  function setCurrent(route) {
    const menu = document.getElementById('discoverNavigation');
    const about = route === '#/about';
    const link = menu?.querySelector('[data-about-link]');
    if (about) link?.setAttribute('aria-current','page');
    else link?.removeAttribute('aria-current');
    menu?.querySelector('.nav-main-link')?.classList.toggle('active-link',about || /^#\/contact(?:\?|$)|^#contact$/.test(route));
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

  window.ArtyAbout = {setCurrent,observe};
})();
