import { frame, mount, until } from './threadStage'
import { useState } from 'react'
import { atlasWork } from '@/components/atlas/work'
import { deriveSessionView } from '@/components/session/sessionView'
import { ThreadAtlas } from '@/components/atlas/ThreadAtlas'
import css from '../../src/renderer/src/components/atlas/atlas.css?raw'

const style = document.createElement('style')
style.textContent = css
document.head.append(style)
const chart = (y: number) =>
  `<svg viewBox="0 0 400 200"><path d="M0 150 L140 80 L200 ${y} L400 50" fill="none" stroke="teal" stroke-width="4"/></svg>`
const nodes = ['Activity across the week', 'Morning and evening movement', 'Time outside by weekday', 'Distance over the past month'].map(
  (title, index) => ({
    id: 'chart' + index,
    title,
    order: index,
    rev: 1,
    html: chart(index * 30),
    description: 'A comparison of daily totals and the previous week, with longer weekend walks shown alongside the weekday pattern.',
  }),
)
const connected = Promise.withResolvers<EventTarget>()
window.fetch = async () => Response.json({})
window.EventSource = class extends EventTarget {
  constructor() {
    super()
    connected.resolve(this)
  }
  close() {}
} as typeof EventSource

let seq = 0
async function publish(nodes: object[]) {
  const stream = await connected.promise
  const data = { topic: 'Activity', topics: ['Activity'], nodes, seq: ++seq }
  stream.dispatchEvent(new MessageEvent('atlas_topic', { data: JSON.stringify(data) }))
}

function Board() {
  const [phase, work] = useState('idle')
  Object.assign(window, { work })
  const session = { id: 'activity', runtime: 'acp', status: phase === 'idle' ? 'idle' : 'running', runtime_ref: { agent: 'codex' } }
  const view = deriveSessionView({
    session,
    messages: [],
    acp_last_event_at: new Date().toISOString(),
    acp_plan: phase === 'plan' ? [{ content: 'Compare the days', status: 'in_progress' }] : [],
  }, [])
  return (
    <ThreadAtlas
      sessionId="activity"
      work={atlasWork(session, view, view.running)}
      inset={0}
      onOpenFile={() => {}}
      onReport={() => {}}
    />
  )
}

const get = (selector: string) => document.querySelector<HTMLElement>(selector)
const reader = () => get('.atlas-scene:not([inert]) .atlas-reader')
const pending = () => get('.atlas-scene[inert]')
const opacity = (element: Element) => Number(getComputedStyle(element).opacity)

function sample() {
  const stage = get('.atlas-stage')!.getBoundingClientRect()
  const header = get('.atlas-head')!.getBoundingClientRect()
  const detail = get('.atlas-reader')
  const rect = detail?.getBoundingClientRect()
  const path = get('.atlas-path')
  const total = Array.from(document.querySelectorAll('.atlas-scene')).reduce((sum, node) => sum + opacity(node), 0)
  return {
    time: performance.now(),
    layout: [header.top, header.bottom, stage.top, stage.bottom],
    total,
    opacity: detail ? opacity(detail.parentElement!) : 0,
    path: path ? opacity(path) : 0,
    top: rect?.top,
    width: rect?.width,
  }
}

async function navigate(selector: string, id = '') {
  const samples = [sample()]
  get(selector)!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await until('arrival ' + id, () => {
    samples.push(sample())
    return !pending() && (reader()?.dataset.atlasNode ?? '') === id
  })
  await frame()
  samples.push(sample())
  return samples
}

Object.assign(window, {
  async start() {
    mount('activity', <Board />)
    const html = '<div style="height:1500px" onwheel="event.stopPropagation()">Daily log</div>'
    await publish([...nodes, { id: 'log', title: 'Daily activity log', html, order: 4 }, { id: 'note', title: 'About these estimates', order: 5 }])
    await until('widgets', () => document.querySelectorAll('.atlas-tile iframe').length === 5)
    await frame()
  },
  async reverse() {
    const tile = get('[data-atlas-node="chart0"] .atlas-enter')!
    const box = tile.getBoundingClientRect()
    const pinch = (deltaY: number) =>
      tile.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
          ctrlKey: true,
          deltaY,
        }),
      )
    pinch(-24)
    const samples = [sample()]
    await until('entering', () => {
      samples.push(sample())
      return pending() && samples.at(-1)!.opacity > 0.2
    })
    pinch(30)
    await until('reversed', () => {
      samples.push(sample())
      return !pending()
    })
    if (!tile.isConnected || reader()) throw new Error('Reverse pinch was lost during opening')
    return samples
  },
  navigate,
  sample,
  get,
  reader,
  pending,
  until,
  frame,
  revise: () => publish([{ ...nodes[0], rev: seq + 1, html: chart(185) }]),
  remove: () => publish([{ id: 'chart0', rev: seq + 1, delete: true }]),
})
