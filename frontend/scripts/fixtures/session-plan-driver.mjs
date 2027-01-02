import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'

export default async function drive(window) {
  await checkPlan(window, 'local', 'light')
  const page = window.webContents
  await page.debugger.sendCommand('Emulation.clearDeviceMetricsOverride')
  await page.loadURL(page.getURL())
  await checkPlan(window, 'cloud', 'dark')
  return true
}

async function checkPlan(window, backend, theme) {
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
  const screenshot = async (state, mode = theme) => {
    if (!process.env.JAZ_PLAN_SCREENSHOTS) return
    await run(`document.querySelectorAll('.live-shimmer').forEach(label => {
      for (const animation of label.getAnimations()) animation.currentTime = 1150
    })`)
    const image = await page.capturePage()
    await writeFile(join(process.env.JAZ_PLAN_SCREENSHOTS, `${mode}-${state}.png`), image.toPNG())
  }
  const panel = 'document.querySelector(\'[aria-label="Plan steps"]\')'
  const trigger = 'Array.from(document.querySelectorAll("button[aria-expanded]")).find(button => button.innerText.includes("Verify the thread UI on desktop"))'
  const scroller = `(${trigger}).closest('.overflow-y-auto')`
  const click = async ({ x, y }) => {
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const toggle = async (targetButton = trigger) => {
    const hit = await run(`(() => {
      const { left, top, width, height } = (${targetButton}).getBoundingClientRect()
      const x = Math.round(left + width / 2)
      const y = Math.round(top + height / 2)
      const target = document.elementFromPoint(x, y)
      return { x, y, matches: (${targetButton}).contains(target), target: target?.outerHTML.slice(0, 250) }
    })()`)
    assert.equal(hit.matches, true, JSON.stringify(hit))
    await click(hit)
  }
  const pin = async () => {
    await run(`(() => {
      const scroller = ${scroller}
      scroller.scrollTop = scroller.scrollHeight
    })()`)
    await wait(`(() => {
      const rect = (${trigger}).getBoundingClientRect()
      return rect.top < innerHeight - rect.bottom
    })()`)
  }

  await run(`openThread(${JSON.stringify(backend)}, ${JSON.stringify(theme)})`)
  await wait(`(${trigger})?.getBoundingClientRect().bottom < innerHeight - 90`)
  assert.equal(await run('document.body.innerText.match(/Verify the thread UI on desktop/g).length'), 1)
  assert.equal(await run('document.body.innerText.includes("Working")'), false)
  assert.equal(await run('document.body.innerText.includes("still marked running")'), false)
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
  assert.equal(await run(`!${panel} || Boolean(${panel}.closest('[inert]'))`), true)
  await wait(`!${panel}`)
  assert.equal(await run(`document.activeElement === (${trigger})`), true)

  await cdp('Emulation.setDeviceMetricsOverride', { width: 420, height: 220, deviceScaleFactor: 1, mobile: false })
  await pin()
  await toggle()
  await wait(`${panel}?.closest('[data-side="below"]')?.style.opacity === '1'`)
  await screenshot('below')
  await click({ x: 407, y: 115 })
  await wait(`!${panel}`)
  await pin()
  await toggle()
  await wait(panel)
  await run('nextPlanStep()')
  await wait(`${panel}?.querySelector('[aria-current="step"]')?.textContent === 'Run the production build'`)
  await cdp('Emulation.clearDeviceMetricsOverride')
  await run('showRuns()')
  const count = 'document.querySelector("[data-thread-status] button:last-of-type")'
  const tree = 'document.querySelector(\'[aria-label="Active subagents"]\')'
  await wait(`${count}?.innerText.includes('4 subagents') && ${panel}`)
  await toggle(count)
  await wait(`!${panel} && ${tree}?.style.opacity === '1'`)
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await wait(`!${tree} && document.activeElement === ${count}`)
  await run('clearPlan()')
  await wait(`document.querySelectorAll('[data-thread-status] button').length === 1`)
  await toggle(count)
  await wait(`${tree}?.style.opacity === '1'`)
  assert.equal(await run(`${tree}.querySelectorAll('li').length`), 4)
  assert.equal(await run(`${tree}.querySelectorAll('.tabular-nums').length`), 4)
  assert.ok(await run(`Array.from(${tree}.querySelectorAll('[title]')).some(el => el.scrollWidth > el.clientWidth)`))
  const timer = `${tree}.querySelector('.tabular-nums').innerText`
  const initial = await run(timer)
  await wait(`${timer} !== ${JSON.stringify(initial)}`)
  await wait(`${tree}.getBoundingClientRect().bottom < ${count}.getBoundingClientRect().top`)
  await screenshot(`${backend}-subagents`)
  if (backend === 'local') {
    await run("document.documentElement.classList.add('dark')")
    await run(`Promise.all(${count}.getAnimations().map(animation => animation.finished))`)
    await screenshot('local-subagents', 'dark')
    const branch = `${tree}.querySelector('button')`
    assert.equal(await run(`${tree}.querySelectorAll('ul ul li').length`), 2)
    await toggle(branch)
    await wait(`${tree}.querySelectorAll('li').length === 2`)
    await toggle(branch)
    await wait(`${tree}.querySelectorAll('li').length === 4`)
  }
  await run('showRuns(true)')
  await wait(`!${tree} && !${count} && document.body.innerText.includes('Working')`)

  await cdp('Emulation.setDeviceMetricsOverride', { width: 420, height: 220, deviceScaleFactor: 1, mobile: false })
  await run('openFixedPlan()')
  await wait(trigger)
  await toggle()
  await wait(`${panel}?.style.opacity === '1'`)
  const anchorTop = await run(`(${trigger}).getBoundingClientRect().top`)
  await cdp('Emulation.setDeviceMetricsOverride', { width: 420, height: 203, deviceScaleFactor: 1, mobile: false })
  await wait(`${panel}?.getBoundingClientRect().bottom <= innerHeight - 6`)
  assert.equal(await run(`(${trigger}).getBoundingClientRect().top`), anchorTop)
}
