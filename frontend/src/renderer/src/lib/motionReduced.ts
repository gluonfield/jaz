// Whether decorative motion is off right now, by the system's setting or the
// app's own. For code that animates outside React's render.
export function motionReduced(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.documentElement.classList.contains('jaz-no-effects')
}
