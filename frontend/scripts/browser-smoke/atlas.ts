async function pinchOut(target: Element) {
  const box = target.getBoundingClientRect()
  const x = Math.round(box.x + box.width / 2)
  const y = Math.round(box.y + box.height / 2)
  if (document.elementFromPoint(x, y) !== target) throw new Error('Pinch missed the open artifact')
  await window.smoke.wheel(x, y, 8, true)
  await window.smoke.wheel(x, y, 20, true)
}

async function capture(name: string) {
  await new Promise((resolve) => setTimeout(resolve, 480))
  await window.smoke.capture('atlas-' + name)
}

async function callTool(backend: string, thread: string, name: string, args: object) {
  const response = await fetch(`${backend}/mcp/atlas/${thread}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  if (!response.ok) throw new Error(await response.text())
  const result = await response.json()
  if (result.error || result.result.isError) throw new Error(JSON.stringify(result))
  return result.result.structuredContent
}

export async function exerciseAtlas(
  element: HTMLElement,
  backend: string,
  until: (check: () => boolean) => Promise<void>,
  chatToggle: () => HTMLButtonElement,
) {
  await until(() => Boolean(element.querySelector('[data-atlas-node="desktop"]')))
  if (element.querySelector('button[aria-label="Topics"]')) throw new Error('Atlas offered a switch for a single topic')
  await capture('chat')
  chatToggle().click()
  await until(() => Boolean(element.querySelector('.atlas-floating .composer-input')))
  const tile = () => element.querySelector<HTMLElement>('[data-atlas-node="desktop"]')!
  await until(() => tile().querySelector('img')!.naturalWidth > 0)
  await until(() => !element.querySelector('.canvas-chat')!.checkVisibility({ visibilityProperty: true }))
  if (element.querySelectorAll('.atlas-label svg').length !== 1) throw new Error('Atlas charted a non-metric label or omitted a dated metric')
  await capture('home')
  const image = element.querySelector<HTMLButtonElement>('[data-atlas-node="harness"] .atlas-enter')!
  image.click()
  await until(() => !image.isConnected && Boolean(element.querySelector<HTMLImageElement>('.atlas-reader img')?.naturalWidth))
  await capture('image')
  await pinchOut(element.querySelector('.atlas-reader img')!)
  await until(() => Boolean(tile()) && !element.querySelector('.atlas-reader'))
  const plan = () => element.querySelector<HTMLButtonElement>('.atlas-plan button')
  const working = () => element.querySelector('.atlas-plan [role="status"]')?.textContent === 'Codex · Working'
  if (plan() || !working()) throw new Error('Missing live Atlas status without a plan')
  const setPlan = async (status: string) => {
    const response = await fetch(`${backend}/atlas-plan/${status}`, { method: 'POST' })
    if (!response.ok) throw new Error(await response.text())
  }
  await setPlan('in_progress')
  await until(() => plan()?.textContent === 'Check the latency trend')
  await capture('plan')
  plan()!.click()
  await until(() => Boolean(document.querySelector('[aria-label="Plan steps"]')?.textContent?.includes('Compare response times')))
  await capture('steps')
  await window.smoke.key('Escape')
  await setPlan('completed')
  await until(() => !plan() && working())
  await callTool(backend, 'atlas-view', 'atlas_presence', { node: 'desktop', child: 'Reader check', x: 0.67, y: 0.46 })
  await until(() => tile().querySelector('.atlas-cursor[data-kind="child"]')?.textContent === 'Reader check')
  await capture('presence')
  const map = element.querySelector('.atlas-map')!
  const position = map.getBoundingClientRect()
  await window.smoke.pointer('mouseMove', Math.round(position.x + position.width / 2), Math.round(position.y + position.height / 2))
  await until(() => getComputedStyle(map).opacity === '1')
  if (map.getBoundingClientRect().x !== position.x || map.getBoundingClientRect().width !== position.width)
    throw new Error('Hover moved the mini-map')
  await capture('map')
  tile().querySelector<HTMLButtonElement>('[aria-label^="Peek"]')!.click()
  await until(() => Boolean(element.querySelector('.atlas-peek')))
  await capture('peek')
  const bounds = tile().getBoundingClientRect()
  await window.smoke.wheel(Math.round(bounds.x + 90), Math.round(bounds.y + 50), -9, true)
  await until(() => Boolean(element.querySelector('.atlas-scene[inert]')) && tile().getBoundingClientRect().width > bounds.width)
  await until(() => !element.querySelector('.atlas-scene[inert]') && Boolean(tile()))
  await window.smoke.wheel(Math.round(bounds.x + 90), Math.round(bounds.y + 50), -64)
  await until(() => !tile() && Boolean(element.querySelector('[data-atlas-node="reader"]')))
  const reader = element.querySelector('[data-atlas-node="reader"]')
  await until(() => Boolean(reader?.querySelector('.atlas-preview')?.textContent?.includes('Reading documents')))
  if (element.querySelector('[data-atlas-node="threads"] .atlas-enter')) throw new Error('Plain leaf led to an empty view')
  await callTool(backend, 'atlas-view', 'edit_atlas', {
    op: 'rename',
    nodes: [{ id: 'threads', parent: 'desktop', rev: 1, title: 'Team threads', description: 'Conversation history' }],
  })
  await until(() => element.querySelector('[data-atlas-node="threads"] .atlas-title')?.textContent === 'Team threads')
  if (!reader?.isConnected) throw new Error('Atlas replaced a neighbouring tile during an edit')
  await until(() => Boolean(element.querySelector('[data-atlas-node="threads"] .atlas-cursor')))
  await capture('nested')
  element.querySelector<SVGGElement>('.atlas-map [aria-label="Mobile"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await until(() => document.activeElement?.getAttribute('data-atlas-node') === 'phone')
  if (element.querySelector('.atlas-reader')) throw new Error('Map opened a plain fact in a reader')
  tile().querySelector<HTMLButtonElement>('.atlas-enter')!.click()
  await until(() => !tile() && Boolean(element.querySelector('[data-atlas-node="reader"]')))
  await window.smoke.wheel(Math.round(bounds.x + 90), Math.round(bounds.y + 50), 60, true)
  await until(() => Boolean(tile()) && !element.querySelector('[data-atlas-node="reader"]'))
  await window.smoke.key('k', ['meta'])
  await until(() => document.activeElement?.getAttribute('aria-label') === 'Search or run a command')
  for (const ch of 'reader') await window.smoke.key(ch)
  await until(() => Boolean(document.querySelector('[aria-label="Command palette"]')?.textContent?.includes('Reader · Jaz › Desktop/Web')))
  await capture('search')
  await window.smoke.key('Enter')
  await until(() => Boolean(element.querySelector('.atlas-reader')?.textContent?.includes('Open a linked document directly')))
  await capture('reader')
  element.querySelector<HTMLButtonElement>('button[aria-label="Back one level"]')!.click()
  await until(() => !element.querySelector('.atlas-reader') && Boolean(element.querySelector('[data-atlas-node="reader"]')))
  element.querySelector<HTMLButtonElement>('button[aria-label="Topic overview"]')!.click()
  await until(() => Boolean(tile()) && !element.querySelector('.atlas-reader'))
  const menu = async (label: string) => {
    tile().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 240 }))
    const action = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === label)
    await until(() => Boolean(action()))
    action()!.click()
  }
  await menu('Comment')
  await until(() => Boolean(document.querySelector('textarea[name="comment"]')))
  const note = document.querySelector<HTMLTextAreaElement>('textarea[name="comment"]')!
  note.value = 'Clarify this section'
  note.form!.requestSubmit()
  await until(() => element.textContent!.includes('Clarify this section'))
  const composer = element.querySelector<HTMLTextAreaElement>('.composer-input')!
  composer.focus()
  document.execCommand('insertText', false, 'Keep the notes.')
  await until(() => composer.value === 'Keep the notes.')
  await menu('Delete')
  await until(() => composer.value.startsWith('Keep the notes.\nPlease remove “Desktop/Web”') && document.activeElement === composer)
  if (!tile()) throw new Error('Delete removed the Atlas node before the draft was sent')
  await capture('draft')
  await window.smoke.resize(390, 820)
  await until(() => tile().getBoundingClientRect().width > 150 && tile().getBoundingClientRect().width < 200)
  await setPlan('pending')
  await until(() => Boolean(plan()))
  await capture('narrow')
  await setPlan('completed')
  await until(() => !plan() && working())
  await window.smoke.wheel(100, 200, 160)
  await until(() => element.querySelector('.atlas-scene')!.scrollTop > 0)
  chatToggle().click()
}

export async function exerciseStandaloneAtlas(
  element: HTMLElement,
  backend: string,
  until: (check: () => boolean) => Promise<void>,
  threadId: () => string,
) {
  await until(() => Boolean(element.querySelector('button[aria-label="Atlas"]')))
  element.querySelector<HTMLButtonElement>('button[aria-label="Atlas"]')!.click()
  await until(() => Boolean(element.querySelector('[placeholder="What should Atlas remember?"]:enabled')))
  const composer = element.querySelector<HTMLTextAreaElement>('.composer-input')!
  composer.focus()
  document.execCommand('insertText', false, 'Keep the key insights')
  await until(() => composer.value === 'Keep the key insights')
  await window.smoke.key('Enter')
  await until(() => Boolean(element.querySelector('.atlas-empty h2')))
  if (element.querySelector('.atlas-plan, .atlas-head [aria-label="Topics"]')) throw new Error('Empty Atlas has a plan or picker')
  await capture('empty')
  element.querySelector<HTMLButtonElement>('button[aria-label="Hide chat"]')!.click()
  await until(() => Boolean(element.querySelector('.atlas-floating .composer-input')))
  const thread = threadId()
  const view = await callTool(backend, thread, 'read_atlas', {})
  if (view.seq || !view.root.endsWith('/chats/' + thread)) throw new Error('Wrong standalone Atlas root')
  await callTool(backend, thread, 'edit_atlas', {
    topic: 'Performance',
    op: 'init',
    nodes: [
      {
        id: 'notes',
        rev: 0,
        title: 'Latency fell',
        label: 'Response time · ms',
        metric: [
          { date: '2026-05-01', value: 110 },
          { date: '2026-05-03', value: 92 },
          { date: '2026-05-05', value: 101 },
          { date: '2026-05-08', value: 82 },
        ],
      },
      {
        id: 'capacity',
        rev: 0,
        title: 'Capacity remaining',
        label: '12 of 48 slots',
        order: 1,
        html: `<svg viewBox="0 0 320 164" xmlns="http://www.w3.org/2000/svg"><circle cx="160" cy="82" r="62" fill="none" stroke="#274c771c" stroke-width="15"/><circle cx="160" cy="82" r="62" fill="none" stroke="#274c77" stroke-width="15" stroke-dasharray="97.39 400" transform="rotate(-90 160 82)"/><text x="160" y="96" text-anchor="middle" font-size="42" font-family="Georgia" fill="#274c77">25%</text></svg>`,
      },
    ],
  })
  const tile = () => element.querySelector('.atlas-tile[data-atlas-node="notes"]')
  await until(() => tile()?.querySelector('.atlas-title')?.textContent === 'Latency fell')
  const widget = () => element.querySelector('[data-atlas-node="capacity"]')
  await until(() => Boolean(tile()?.querySelector('.atlas-metric svg') && widget()?.querySelector('iframe[sandbox]')))
  if (element.querySelector('.atlas-nest, .atlas-head [aria-label="Topics"]')) throw new Error('Leaf or single topic had a dropdown')
  await capture('leaves')
  const back = async () => {
    element.querySelector<HTMLButtonElement>('button[aria-label="Back one level"]')!.click()
    await until(() => Boolean(tile()) && !element.querySelector('.atlas-reader'))
  }
  tile()!.querySelector<HTMLButtonElement>('.atlas-enter')!.click()
  await until(() => !tile() && element.querySelectorAll('.atlas-reader .atlas-metric tbody tr').length === 4)
  await capture('metric')
  await back()
  widget()!.querySelector<HTMLButtonElement>('.atlas-enter')!.click()
  await until(() => !tile() && Boolean(element.querySelector('.atlas-reader iframe[sandbox]')))
  await capture('artifact')
  await pinchOut(element.querySelector('.atlas-reader iframe')!)
  await until(() => Boolean(tile()) && !element.querySelector('.atlas-reader'))
  await callTool(backend, thread, 'edit_atlas', {
    topic: 'Next / launch',
    op: 'init',
    nodes: [{ id: 'notes', rev: 0, title: 'Ready to launch', html: `<div style="height:1400px;text-align:center;font-size:32px">Go live on Friday</div>
      <script>addEventListener('scroll', () => parent.postMessage({ offset: scrollY }, '*'))</script>` }],
  })
  await until(() => Boolean(element.querySelector('button[aria-label="Topics"]')))
  async function choose(name: string) {
    element.querySelector<HTMLButtonElement>('button[aria-label="Topics"]')!.click()
    const item = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent === name)
    await until(() => Boolean(item()))
    if (name === 'Next / launch') {
      await capture('topics')
    }
    item()!.click()
  }
  await choose('Next / launch')
  await until(() => tile()?.querySelector('.atlas-title')?.textContent === 'Ready to launch' && Boolean(tile()?.querySelector('iframe[sandbox]')))
  await callTool(backend, thread, 'atlas_presence', { topic: 'Next / launch', node: 'notes', x: 0.2, y: 0.5 })
  await capture('html')
  if (element.querySelector('.atlas-plan, .atlas-cursor')) throw new Error('Idle Atlas showed live work')
  tile()!.querySelector<HTMLButtonElement>('.atlas-enter')!.click()
  await until(() => !tile() && Boolean(element.querySelector('.atlas-reader iframe')))
  const frame = element.querySelector<HTMLIFrameElement>('.atlas-reader iframe')!
  let scrolled = false
  const receive = (event: MessageEvent) => {
    if (event.source === frame.contentWindow && event.data?.offset > 0) scrolled = true
  }
  window.addEventListener('message', receive)
  try {
    const { x, y } = frame.getBoundingClientRect()
    await window.smoke.pointer('mouseMove', Math.round(x + 60), Math.round(y + 60))
    await window.smoke.wheel(Math.round(x + 60), Math.round(y + 60), 90)
    await until(() => scrolled)
  } finally {
    window.removeEventListener('message', receive)
  }
  await pinchOut(frame)
  await until(() => Boolean(tile()) && !element.querySelector('.atlas-reader'))
  await choose('Performance')
  await until(() => Boolean(tile()?.querySelector('.atlas-metric')) && !element.querySelector('.atlas-cursor'))
  // A live edit can close the current level. Restoring a child must not reopen it.
  const edit = (op: string, nodes: object[]) => callTool(backend, thread, 'edit_atlas', { topic: 'Performance', op, nodes })
  await edit('group', [
    { id: 'notes', rev: 1, title: 'Latency', icon: 'folder' },
    { id: 'first', rev: 0, parent: 'notes', title: 'First observation' },
  ])
  await until(() => Boolean(tile()?.querySelector('.atlas-nest')))
  tile()!.querySelector<HTMLButtonElement>('.atlas-enter')!.click()
  await until(() => !tile() && Boolean(element.querySelector('[data-atlas-node="first"]')))
  await edit('close', [{ id: 'first', rev: 2, delete: true }])
  await until(() => Boolean(tile()) && !element.querySelector('.atlas-path'))
  if (tile()!.querySelector('.atlas-enter, .atlas-nest')) throw new Error('An empty branch still opens')
  await edit('restore', [{ id: 'last', rev: 0, parent: 'notes', title: 'Last observation' }])
  await until(() => Boolean(tile()?.querySelector('.atlas-nest')))
  console.log('ATLAS_TOPICS_PASSED')
}
