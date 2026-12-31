// React's development build records prop diffs as User Timing measures.
// DevTools receives them as they happen, but Chromium also keeps every
// measure in the page's timeline until explicitly cleared.
export function observeReactTimings() {
  new PerformanceObserver((list) => {
    const names = new Set<string>()
    for (const entry of list.getEntries()) {
      if (names.has(entry.name) || !(entry instanceof PerformanceMeasure)) continue
      const tracks = entry.detail?.devtools
      if (tracks?.track === 'Components ⚛' || tracks?.trackGroup === 'Scheduler ⚛') names.add(entry.name)
    }
    for (const name of names) performance.clearMeasures(name)
  }).observe({ type: 'measure' })
}
