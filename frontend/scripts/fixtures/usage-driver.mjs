import { setTimeout } from 'node:timers/promises'

// Walks the Usage page through a month, a week and all time at the Settings
// width, pointing at a bar with real mouse input, then gives one model list
// pricing so cost appears.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  window.setSize(1000, 1400)
  await page('until(() => document.querySelector("[data-bar]")).then(() => true)')
  const month = await page('layout()')
  await page('period("Last 7 days")')
  const week = await page('layout()')
  await setTimeout(500)
  window.webContents.sendInputEvent({ type: 'mouseMove', ...(await page('bar(3)')) })
  const hover = await page('until(() => tooltip(3))')
  window.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 })
  await page('period("All time")')
  const all = await page('layout()')
  await page('price()')
  const priced = await page('layout()')
  return { month, week, hover, all, priced }
}
