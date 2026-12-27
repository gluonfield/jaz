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
  if (element.querySelector('button[aria-label="Projects"]')) throw new Error('Atlas offered a project switch for a single project')
  const capture = async (name: string) => {
    await new Promise((resolve) => setTimeout(resolve, 480))
    await window.smoke.capture('atlas-' + name)
  }
  await capture('chat')
  chatToggle().click()
  await until(() => Boolean(element.querySelector('.atlas-floating .composer-input')))
  const tile = () => element.querySelector<HTMLElement>('[data-atlas-node="desktop"]')!
  await until(() => tile().querySelector('img')!.naturalWidth > 0)
  await until(() => !element.querySelector('.canvas-chat')!.checkVisibility({ visibilityProperty: true }))
  if (element.querySelectorAll('.atlas-label svg').length !== 1) throw new Error('Atlas charted a non-metric label or omitted a dated metric')
  await capture('home')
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
  await callTool(backend, 'atlas-view', 'edit_atlas', {
    op: 'rename',
    nodes: [{ id: 'threads', parent: 'desktop', rev: 1, title: 'Team threads', description: 'Conversation history' }],
  })
  await until(() => element.querySelector('[data-atlas-node="threads"] .atlas-title')?.textContent === 'Team threads')
  if (!reader?.isConnected) throw new Error('Atlas replaced a neighbouring tile during an edit')
  await capture('nested')
  await window.smoke.wheel(Math.round(bounds.x + 90), Math.round(bounds.y + 50), 60, true)
  await until(() => Boolean(tile()) && !element.querySelector('[data-atlas-node="reader"]'))
  await window.smoke.key('k', ['meta'])
  await until(() => document.activeElement?.getAttribute('aria-label') === 'Search or run a command')
  for (const ch of 'reader') await window.smoke.key(ch)
  await until(() => Boolean(document.querySelector('[aria-label="Command palette"]')?.textContent?.includes('Reader · Jaz › Desktop/Web')))
  await capture('search')
  await window.smoke.key('Enter')
  await until(() => Boolean(element.querySelector('.atlas-reader')?.textContent?.includes('Open a project file directly')))
  await capture('reader')
  element.querySelector<HTMLButtonElement>('button[aria-label="Back one level"]')!.click()
  await until(() => !element.querySelector('.atlas-reader') && Boolean(element.querySelector('[data-atlas-node="reader"]')))
  element.querySelector<HTMLButtonElement>('button[aria-label="Project overview"]')!.click()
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
  await capture('narrow')
  await window.smoke.wheel(100, 200, 160)
  await until(() => element.querySelector('.atlas-stage')!.scrollTop > 0)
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
  await until(() => Boolean(element.querySelector('[placeholder="What should we map in Atlas?"]:enabled')))
  const picker = element.querySelector<HTMLButtonElement>('[aria-label="Project: No project"]')
  if (!picker) throw new Error('Atlas auto-selected the only project')
  picker.click()
  const row = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((item) => item.textContent === name)
  await until(() => Boolean(row('Jaz')))
  row('Jaz')!.click()
  const selected = () => element.querySelector<HTMLButtonElement>('[aria-label="Project: Jaz"]')
  await until(() => Boolean(selected()))
  selected()!.click()
  await until(() => Boolean(row('No project')))
  row('No project')!.click()
  await until(() => Boolean(element.querySelector('[aria-label="Project: No project"]')))
  const composer = element.querySelector<HTMLTextAreaElement>('.composer-input')!
  composer.focus()
  document.execCommand('insertText', false, 'Map my notes')
  await until(() => composer.value === 'Map my notes')
  await window.smoke.key('Enter')
  await until(() => element.querySelector('.atlas-empty h2')?.textContent === 'No project')
  const thread = threadId()
  const view = await callTool(backend, thread, 'read_atlas', {})
  if (view.seq || !view.root.endsWith('/chats/' + thread)) throw new Error('Wrong standalone Atlas root')
  await callTool(backend, thread, 'edit_atlas', { op: 'init', nodes: [{ id: 'notes', rev: 0, title: 'My notes' }] })
  const tile = () => element.querySelector('[data-atlas-node="notes"]')
  await until(() => tile()?.querySelector('.atlas-title')?.textContent === 'My notes')
  await callTool(backend, thread, 'atlas_presence', { node: 'notes', x: 0.2, y: 0.5 })
  await until(() => Boolean(tile()?.querySelector('.atlas-cursor')))
  await window.smoke.capture('atlas-no-project')
  async function choose(name: string) {
    element.querySelector<HTMLButtonElement>('button[aria-label="Projects"]')!.click()
    const item = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent === name)
    await until(() => Boolean(item()))
    item()!.click()
  }
  await choose('Jaz')
  await until(() => !tile() && element.querySelector<HTMLImageElement>('[data-atlas-node="harness"] img')?.naturalWidth === 91)
  await choose('No project')
  await until(() => Boolean(tile()) && !element.querySelector('[data-atlas-node="desktop"]'))
  console.log('ATLAS_NO_PROJECT_PASSED')
}
