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

createRoot(document.body).render(<>
  <Sidebar />
  <Transcript />
</>)
