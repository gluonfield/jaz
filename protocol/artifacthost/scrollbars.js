(() => {
  const INPUT_MS = 300;
  const LINGER_MS = 900;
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
    if (!box.hasAttribute('data-scrolling')) {
      if (performance.now() - touched > INPUT_MS) return;
      box.setAttribute('data-scrolling', '');
    }
    clearTimeout(timers.get(box));
    timers.set(box, setTimeout(() => box.removeAttribute('data-scrolling'), LINGER_MS));
  }, { capture: true, passive: true });
})();
