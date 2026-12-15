import assert from 'node:assert/strict'
import console from 'node:console'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { app, BrowserWindow } from 'electron'

const output = process.argv[2]
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.disableHardwareAcceleration()
app.setPath('userData', join(output, 'profile'))

async function run() {
  const script = await readFile(join(output, 'renderer.js'))
  const server = createServer((request, response) => {
    if (request.url === '/renderer.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      return response.end(script)
    }
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end('<!doctype html><body><script defer src="/renderer.js"></script></body>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  await app.whenReady()
  const window = new BrowserWindow({ show: false, focusable: false, width: 800, height: 600, webPreferences: { offscreen: true, backgroundThrottling: false } })
  await window.loadURL(`http://127.0.0.1:${server.address().port}`)
  const result = await window.webContents.executeJavaScript(`(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const find = (selector) => document.querySelector(selector);
    const anchored = {
      switcher: '[role="menu"][aria-label="Switch workspace"]',
      select: '[role="listbox"][aria-label="Fixture select"]',
      model: '[role="listbox"][aria-label="Fixture model"]',
    };
    const shown = () => ({
      switcher: Boolean(find(anchored.switcher)),
      select: Boolean(find(anchored.select)),
      model: Boolean(find(anchored.model)),
      context: [...document.querySelectorAll('button')].some((button) => button.textContent === 'Rename'),
      hover: Boolean(find('[role="tooltip"]')),
    });
    const tops = () => Object.fromEntries(Object.entries(anchored).map(([name, selector]) => [name, find(selector)?.getBoundingClientRect().top]));
    await wait(100);
    find('[aria-label="Workspace: First"]').click();
    find('button[aria-label="Fixture select"]').click();
    find('input[aria-label="Fixture model"]').click();
    const row = find('#row').getBoundingClientRect();
    find('#row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: row.left + 4, clientY: row.top + 4 }));
    find('#hover').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    const streamedFrom = find('#transcript').scrollTop;
    await wait(1000);
    const streamed = find('#transcript').scrollTop > streamedFrom;
    const whileStreaming = shown();
    const before = tops();
    find('#sidebar').scrollTop = 40;
    await wait(200);
    const after = tops();
    const followed = Object.fromEntries(Object.keys(anchored).map((name) => [name, Math.round(before[name] - after[name])]));
    find('#banner').click();
    await wait(200);
    const shifted = Math.round(tops().switcher - after.switcher);
    find('#transcript').dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }));
    await wait(400);
    return { streamed, whileStreaming, followed, shifted, afterWheel: shown() };
  })()`)
  assert.deepEqual(result, {
    streamed: true,
    whileStreaming: { switcher: true, select: true, model: true, context: true, hover: true },
    followed: { switcher: 40, select: 40, model: 40 },
    shifted: 30,
    afterWheel: { switcher: true, select: true, model: true, context: false, hover: false },
  })
  assert.equal(window.isVisible() || window.isFocused(), false)
}

const timeout = setTimeout(() => app.exit(1), 15_000)
run().then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
}).finally(() => clearTimeout(timeout))
