import assert from 'node:assert/strict'

export default async function drive({ webContents: page }) {
  const run = (code) => page.executeJavaScript(code)
  const wait = (condition) => run(`until(${JSON.stringify(condition)}, () => Boolean(${condition}))`)
  const inside = (code) => page.mainFrame.frames[0].executeJavaScript(code)
  await run('start()')
  const opened = await run(`navigate('[data-atlas-node="chart0"] .atlas-enter', 'chart0')`)
  const closed = await run(`navigate('.atlas-path button')`)
  const reversed = await run('reverse()')
  const jumped = await run(`navigate('.atlas-map g[aria-label="Daily activity log"]', 'log')`)
  const size = () => run(`get('.atlas-reader iframe').getBoundingClientRect().toJSON()`)
  const bounds = await size()
  await inside(`
    document.querySelector('div').style.height = '3000px'
    scrollTo(0, 320)
    parent.postMessage({type:'jaz:artifact-height', height: 3000}, '*')
  `)
  await run('frame().then(frame)')
  assert.deepEqual(await size(), bounds)
  assert.equal(await inside('scrollY'), 320)
  const wheel = (deltaY, ctrlKey) =>
    inside(
      `document.querySelector('div').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: ${deltaY}, ctrlKey: ${ctrlKey} }))`,
    )
  assert.equal(await wheel(90, false), true)
  assert.equal(await wheel(8, true), false)
  await wait('pending() && reader().getBoundingClientRect().width < ' + bounds.width)
  assert.equal(await wheel(20, true), false)
  await wait('!reader() && !pending()')

  await page.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 530, deviceScaleFactor: 1, mobile: false })
  await run('frame().then(frame)')
  const layout = await run('sample().layout')
  await run('plan(true)')
  await wait('get(".atlas-plan")')
  assert.deepEqual(await run('sample().layout'), layout)
  await run('get(".atlas-scene").scrollTop = 1000')
  await run('frame().then(frame)')
  const offset = await run('get(".atlas-scene").scrollTop')
  assert.ok(offset > 0)
  const narrow = await run(`navigate('[data-atlas-node="log"] .atlas-enter', 'log')`)
  await inside(`
    const target = document.body
    function pinch(type, gap) {
      const touches = gap ? [0, gap].map((clientX, identifier) => new Touch({target, identifier, clientX, clientY: 60})) : []
      target.dispatchEvent(new TouchEvent(type, {touches, bubbles: true, cancelable: true}))
    }
    pinch('touchstart', 180)
    pinch('touchmove', 105)
    pinch('touchend', 0)
  `)
  await wait('!reader() && !pending()')
  assert.equal(await run('get(".atlas-scene").scrollTop'), offset)
  await run('plan(false)')
  await wait('!get(".atlas-plan")')
  assert.deepEqual(await run('sample().layout'), layout)

  await run(`get('.atlas-map g[aria-label="Activity across the week"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`)
  await wait('pending() && sample().opacity > 0')
  await run('revise()')
  await wait('pending() && reader() && sample().opacity > 0 && sample().opacity < 1')
  await wait('!pending() && reader()')
  await run('remove()')
  await wait('pending() && reader() && sample().opacity < 1')
  await wait('!reader() && !pending()')
  return { opened, closed, jumped, narrow, reversed }
}
