(() => {
  let touched = -Infinity;
  const touch = () => {
    touched = performance.now();
  };
  for (const type of ['wheel', 'touchmove', 'pointerdown']) {
    window.addEventListener(type, touch, { capture: true, passive: true });
  }
  const timers = new WeakMap();
  document.addEventListener('scroll', (event) => {
    const box = event.target instanceof Element ? event.target : document.documentElement;
    const shown = box.hasAttribute('data-scrolling');
    if (!shown && performance.now() - touched > 300) return;
    clearTimeout(timers.get(box));
    if (!shown) box.setAttribute('data-scrolling', '');
    timers.set(box, setTimeout(() => box.removeAttribute('data-scrolling'), 900));
  }, { capture: true, passive: true });
})();
