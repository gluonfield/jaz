import { House, Maximize } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import type { CadCamera } from '@/components/canvas/cadCamera'

const quarterTurn = Math.PI / 2
const faces = [
  { name: 'Top', yaw: 0, elevation: quarterTurn },
  { name: 'Bottom', yaw: 0, elevation: -quarterTurn },
  { name: 'Front', yaw: 0, elevation: 0 },
  { name: 'Back', yaw: Math.PI, elevation: 0 },
  { name: 'Left', yaw: -quarterTurn, elevation: 0 },
  { name: 'Right', yaw: quarterTurn, elevation: 0 },
]

export function ViewCube({ navigation }: { navigation: CadCamera }) {
  const { orbit } = navigation
  const cube = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const sync = () => {
      const pitch = orbit.getPolarAngle() - quarterTurn
      cube.current!.style.transform = `rotateX(${pitch}rad) rotateY(${-orbit.getAzimuthalAngle()}rad)`
    }
    sync()
    orbit.addEventListener('change', sync)
    return () => orbit.removeEventListener('change', sync)
  }, [orbit])

  return (
    <div
      className="cad-navigation"
      role="group"
      aria-label="Model views"
      onFocus={(event) => { event.currentTarget.dataset.focus = event.target.title }}
    >
      <div ref={cube} className="cad-cube">
        {faces.map(({ name, yaw, elevation }) => (
          <button
            key={name}
            type="button"
            title={name}
            style={{ transform: `rotateY(${yaw}rad) rotateX(${elevation}rad) translateZ(var(--half))` }}
            onClick={() => navigation.turn(yaw, quarterTurn - elevation)}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="pointer-events-auto flex gap-0.5 rounded-full bg-surface shadow-sm ring-1 ring-border/70">
        <IconButton className="text-ink-2 pointer-coarse:size-10" aria-label="Isometric view" title="Isometric view" onClick={navigation.home}>
          <House size={15} />
        </IconButton>
        <IconButton className="text-ink-2 pointer-coarse:size-10" aria-label="Fit to view" title="Fit to view" onClick={navigation.fit}>
          <Maximize size={15} />
        </IconButton>
      </div>
    </div>
  )
}
