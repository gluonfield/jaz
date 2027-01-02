(() => {
  const post = (message) => parent.postMessage(message, '*');
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) post({ type: 'jaz:artifact-escape' });
  });
  const theme = (() => {
    try {
      return JSON.parse(window.name)['jaz-theme'];
    } catch {
      return null;
    }
  })();
  if (theme?.vars && document.currentScript) {
    const style = document.createElement('style');
    document.currentScript.before(style);
    const root = style.sheet.cssRules[style.sheet.insertRule(':root{}')].style;
    root.setProperty('color-scheme', theme.scheme === 'dark' ? 'dark' : 'light');
    for (const [name, value] of Object.entries(theme.vars)) {
      if (/^--[a-z0-9-]+$/.test(name) && typeof value === 'string') root.setProperty(name, value);
    }
  }
  let hydrated = document.readyState === 'complete';
  let lastHeight = 0;
  const measureHeight = () => {
    const body = document.body;
    if (!body) return 0;
    const rootStyle = getComputedStyle(document.documentElement);
    const bodyStyle = getComputedStyle(body);
    const rect = body.getBoundingClientRect();
    const borderTop = parseFloat(rootStyle.borderTopWidth) || 0;
    const borderBottom = parseFloat(rootStyle.borderBottomWidth) || 0;
    const paddingBottom = parseFloat(rootStyle.paddingBottom) || 0;
    const bottomMargin = Math.max(parseFloat(bodyStyle.marginBottom) || 0, 0);
    return Math.ceil(Math.max(rect.height + borderTop + borderBottom, rect.bottom + (window.scrollY || 0) + bottomMargin + borderBottom + paddingBottom));
  };
  const measure = () => {
    const height = measureHeight();
    if (height <= 8) return;
    if (!hydrated && height < window.innerHeight) return;
    if (height === lastHeight) return;
    lastHeight = height;
    post({ type: 'jaz:artifact-height', height });
  };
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
  let observed = false;
  const observeBody = () => {
    if (observed || !document.body) return;
    observed = true;
    new ResizeObserver(measure).observe(document.body);
  };
  if (document.body) {
    observeBody();
    measure();
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      observeBody();
      measure();
    }, { once: true });
  }
  window.addEventListener('load', () => {
    hydrated = true;
    observeBody();
    measure();
  });
  requestAnimationFrame(measure);
})();
