(() => {
  const post = (message) => parent.postMessage(message, '*');
  const theme = (() => {
    try {
      return JSON.parse(window.name)['jaz-theme'];
    } catch {
      return null;
    }
  })();
  if (theme && typeof theme.vars === 'object' && document.currentScript) {
    const style = document.createElement('style');
    document.currentScript.before(style);
    const root = style.sheet.cssRules[style.sheet.insertRule(':root{}')].style;
    root.setProperty('color-scheme', theme.scheme === 'dark' ? 'dark' : 'light');
    for (const [name, value] of Object.entries(theme.vars)) {
      if (/^--[a-z0-9-]+$/.test(name) && typeof value === 'string') root.setProperty(name, value);
    }
  }
  const measure = () => post({ type: 'jaz:artifact-height', height: Math.max(document.body?.scrollHeight || 0, document.documentElement.offsetHeight) });
  window.sendPrompt = (text, files) => post({ type: 'jaz:artifact-send-prompt', text: String(text || ''), files: Array.from(files || []) });
  window.openLink = (href) => post({ type: 'jaz:artifact-link', href: String(href || '') });
  window.openView = (name, title) => post({ type: 'jaz:artifact-open-view', name: String(name || ''), title: String(title || '') });
  window.addEventListener('error', (event) => post({ type: 'jaz:artifact-error', message: String(event.message || 'Artifact script error') }));
  window.addEventListener('unhandledrejection', (event) => post({ type: 'jaz:artifact-error', message: String(event.reason?.message || event.reason || 'Artifact promise rejection') }));
  document.addEventListener('click', (event) => {
    const link = event.target?.closest?.('a[href]');
    if (!link) return;
    event.preventDefault();
    window.openLink(link.getAttribute('href'));
  });
  new ResizeObserver(measure).observe(document.documentElement);
  window.addEventListener('load', measure);
  requestAnimationFrame(measure);
})();
