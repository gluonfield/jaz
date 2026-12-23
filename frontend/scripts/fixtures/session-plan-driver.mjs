import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'

export default async function drive(window) {
  const { webContents: page } = window
  const run = (script) => page.executeJavaScript(script)
  const cdp = (command, params) => page.debugger.sendCommand(command, params)
  const wait = (condition) => run(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 4000
    function check() {
      if (${condition}) return resolve()
      if (performance.now() > deadline) return reject(new Error(${JSON.stringify(condition)}))
      requestAnimationFrame(check)
    }
    check()
  })`)
  const theme = process.env.JAZ_PLAN_TEST_THEME ?? 'light'
  const screenshot = async (state) => {
    if (!process.env.JAZ_PLAN_SCREENSHOTS) return
    await run(`document.querySelectorAll('.live-shimmer').forEach(label => {
      for (const animation of label.getAnimations()) animation.currentTime = 1150
    })`)
    const image = await page.capturePage()
    await writeFile(join(process.env.JAZ_PLAN_SCREENSHOTS, `${theme}-${state}.png`), image.toPNG())
  }
  const panel = 'document.querySelector(\'[aria-label="Plan steps"]\')'
  const trigger = 'Array.from(document.querySelectorAll("button[aria-expanded]")).find(button => button.innerText.includes("Verify the thread UI on desktop"))'
  const click = async ({ x, y }) => {
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const toggle = async () => {
    const hit = await run(`(() => {
      const { left, top, width, height } = (${trigger}).getBoundingClientRect()
      const x = Math.round(left + width / 2)
      const y = Math.round(top + height / 2)
      const target = document.elementFromPoint(x, y)
      return { x, y, matches: (${trigger}).contains(target), target: target?.outerHTML.slice(0, 250) }
    })()`)
    assert.equal(hit.matches, true, JSON.stringify(hit))
    await click(hit)
  }
  const pin = () => run(`(() => {
    const scroller = (${trigger}).closest('.overflow-y-auto')
    scroller.scrollTop = scroller.scrollHeight
  })()`)

  await run(`openThread(${theme === 'dark'})`)
  await wait(`(${trigger})?.getBoundingClientRect().bottom < innerHeight - 90`)
  assert.equal(await run('document.body.innerText.match(/Verify the thread UI on desktop/g).length'), 1)
  assert.equal(await run('document.body.innerText.includes("Working")'), false)
  await screenshot('collapsed')

  await toggle()
  await wait(`${panel}?.closest('[data-side]')?.style.opacity === '1'`)
  assert.deepEqual(await run(`(() => {
    const dialog = ${panel}
    const list = dialog.querySelector('ul')
    const panelRect = dialog.getBoundingClientRect()
    const triggerRect = (${trigger}).getBoundingClientRect()
    const rows = Array.from(list.children)
    return {
      above: panelRect.bottom < triggerRect.top,
      labels: rows.map(row => row.lastElementChild.textContent.replace(/^Completed: /, '').trim()),
      checks: list.querySelectorAll('svg').length,
      current: list.querySelector('[aria-current="step"]').lastElementChild.innerText,
      shimmer: getComputedStyle(list.querySelector('[aria-current="step"]').lastElementChild).animationName,
      glass: getComputedStyle(dialog).backdropFilter,
    }
  })()`), {
    above: true,
    labels: ['Review the chat and search layouts', 'Align the composer and search heights', 'Verify the thread UI on desktop', 'Run the production build'],
    checks: 2,
    current: 'Verify the thread UI on desktop',
    shimmer: 'live-shimmer-sweep',
    glass: 'blur(16px) saturate(1.25)',
  })
  assert.equal(await run('Boolean(document.querySelector(\'[aria-label="Scroll to latest message"]\'))'), false)
  await screenshot('expanded')

  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await wait(`!${panel}`)
  assert.equal(await run(`document.activeElement === (${trigger})`), true)

  await cdp('Emulation.setDeviceMetricsOverride', { width: 420, height: 245, deviceScaleFactor: 1, mobile: false })
  await pin()
  await wait(`(${trigger})?.getBoundingClientRect().top < 110`)
  await toggle()
  await wait(`${panel}?.closest('[data-side="below"]')?.style.opacity === '1'`)
  await screenshot('below')
  await click({ x: 407, y: 115 })
  await wait(`!${panel}`)
  await pin()
  await wait(`(${trigger})?.getBoundingClientRect().top < 110`)
  await toggle()
  await wait(panel)
  await run('nextPlanStep()')
  await wait(`${panel}?.querySelector('[aria-current="step"]')?.textContent === 'Run the production build'`)
  await run('clearPlan()')
  await wait(`!${panel} && document.body.innerText.includes('Working')`)
  return true
}
