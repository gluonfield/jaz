import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useThreadAutoScroll } from '@/components/session/useThreadAutoScroll'
import { SidebarWorkspaceSwitcher } from '@/components/sidebar/SidebarWorkspaceSwitcher'
import { HoverCard, HoverCardGroup } from '@/components/ui/HoverCard'
import { ModelCombobox } from '@/components/ui/ModelCombobox'
import { ContextMenu, MenuRow } from '@/components/ui/Popover'
import { Select } from '@/components/ui/Select'

// A reply streaming into the real transcript scroller, which follows it to the bottom.
function Transcript() {
  const { attachScroll, onScroll } = useThreadAutoScroll({ resetKey: 'fixture' })
  const [lines, setLines] = useState(1)
  useEffect(() => {
    const timer = setInterval(() => setLines((count) => count + 1), 20)
    return () => clearInterval(timer)
  }, [])
  return (
    <div id="transcript" ref={attachScroll} onScroll={onScroll} style={{ height: 160, overflowY: 'auto' }}>
      <div>
        {Array.from({ length: lines }, (_, index) => <p key={index}>Streamed line {index}</p>)}
      </div>
    </div>
  )
}

function Sidebar() {
  const [choice, setChoice] = useState('one')
  const [model, setModel] = useState('')
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  const [banner, setBanner] = useState(false)
  return (
    <div id="sidebar" style={{ height: 240, overflowY: 'auto', overflowAnchor: 'none' }}>
      <button id="banner" onClick={() => setBanner(true)}>Show banner</button>
      {banner ? <p style={{ height: 30, margin: 0 }}>Banner</p> : null}
      <SidebarWorkspaceSwitcher />
      <Select
        aria-label="Fixture select"
        value={choice}
        options={[{ value: 'one', label: 'One' }, { value: 'two', label: 'Two' }]}
        onChange={setChoice}
      />
      <ModelCombobox
        aria-label="Fixture model"
        value={model}
        suggestions={[{ value: 'model', label: 'Model', reasoning: { status: 'unavailable' } }]}
        onChange={setModel}
      />
      <HoverCardGroup>
        <HoverCard content="Thread preview">
          <p id="hover">Hovered thread</p>
        </HoverCard>
      </HoverCardGroup>
      <p
        id="row"
        onContextMenu={(event) => {
          event.preventDefault()
          setPoint({ x: event.clientX, y: event.clientY })
        }}
      >
        Thread with a context menu
      </p>
      {point ? (
        <ContextMenu point={point} onClose={() => setPoint(null)}>
          <MenuRow onClick={() => setPoint(null)}>Rename</MenuRow>
        </ContextMenu>
      ) : null}
      <div style={{ height: 1000 }} />
    </div>
  )
}

const anchored = {
  switcher: '[role="menu"][aria-label="Switch workspace"]',
  select: '[role="listbox"][aria-label="Fixture select"]',
  model: '[role="listbox"][aria-label="Fixture model"]',
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function find(selector: string) {
  const element = document.querySelector<HTMLElement>(selector)
  if (!element) throw new Error(`Missing ${selector}`)
  return element
}

function shown() {
  return {
    switcher: Boolean(document.querySelector(anchored.switcher)),
    select: Boolean(document.querySelector(anchored.select)),
    model: Boolean(document.querySelector(anchored.model)),
    context: [...document.querySelectorAll('button')].some((button) => button.textContent === 'Rename'),
    hover: Boolean(document.querySelector('[role="tooltip"]')),
  }
}

function tops(): Record<string, number> {
  return Object.fromEntries(Object.entries(anchored).map(([name, selector]) => [name, document.querySelector(selector)?.getBoundingClientRect().top ?? NaN]))
}

function moved(from: Record<string, number>, to: Record<string, number>) {
  return Object.fromEntries(Object.keys(anchored).map((name) => [name, Math.round(to[name] - from[name])]))
}

// Opens every menu while the reply streams, then moves their triggers by scrolling
// and by layout, then scrolls the wheel outside them.
async function scenario() {
  await wait(100)
  find('[aria-label="Workspace: First"]').click()
  find('button[aria-label="Fixture select"]').click()
  find('input[aria-label="Fixture model"]').click()
  const row = find('#row').getBoundingClientRect()
  find('#row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: row.left + 4, clientY: row.top + 4 }))
  find('#hover').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  const transcript = find('#transcript')
  const streamedFrom = transcript.scrollTop
  await wait(1000)
  const streamed = transcript.scrollTop > streamedFrom
  const whileStreaming = shown()
  const unscrolled = tops()
  find('#sidebar').scrollTop = 40
  await wait(200)
  const scrolled = tops()
  find('#banner').click()
  await wait(200)
  const shifted = tops()
  transcript.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }))
  await wait(400)
  return {
    streamed,
    whileStreaming,
    followedScroll: moved(unscrolled, scrolled),
    followedLayout: moved(scrolled, shifted),
    afterWheel: shown(),
  }
}

Object.assign(window, { scenario })
createRoot(document.body).render(<>
  <Sidebar />
  <Transcript />
</>)
