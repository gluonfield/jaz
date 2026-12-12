import { type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { OPEN_MS, between } from '@/components/launch/afterglow/motion'
import { createAfterglow } from '@/components/launch/afterglow/renderer'
import { HORIZON } from '@/components/launch/afterglow/sky'
import { clientRuntime } from '@/lib/clientRuntime'
import { devPreview } from '@/lib/devPreview'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

const NIGHT = '#040611'
// The line is not left before it has been drawn and the name read.
const NAMED_MS = 1300

// `?entrance` plays the boot entrance in a browser dev build; it otherwise
// belongs to the desktop app's main window, where there is a boot to cover.
export const bootEntrance = clientRuntime.windowKind === 'main' && (clientRuntime.kind === 'electron' || devPreview('entrance') !== null)

const Stage = createContext({ up: false, hold: () => () => {} })

export const useHorizonUp = () => useContext(Stage).up

// Raises the stage and keeps it up while mounted.
function useHorizon() {
  const { hold } = useContext(Stage)
  useLayoutEffect(hold, [hold])
}

// What goes under the line, once it has been drawn: a status, or the choices a
// launch needs.
export function HorizonBelow({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  useHorizon()
  return (
    <div
      className="night fixed inset-x-0 bottom-0 overflow-y-auto px-6 pb-8 text-ink"
      style={{ top: `calc(${HORIZON * 100}% + 24px)` }}
    >
      <div className={`mx-auto flex w-full flex-col items-center ${wide ? 'max-w-[760px]' : 'max-w-[340px]'}`}>{children}</div>
    </div>
  )
}

// What stands on the line: it is cut off at the line, so it can rise from
// behind it. It does not hold the stage; what is under the line does.
export function HorizonAbove({ children }: { children: ReactNode }) {
  return (
    <div
      aria-hidden
      className="night pointer-events-none fixed inset-x-0 top-0 overflow-hidden"
      style={{ bottom: `calc(${(1 - HORIZON) * 100}% + 1px)` }}
    >
      {children}
    </div>
  )
}

// A wait: under the line where the stage is up, and otherwise late and quiet
// in the page, without raising the stage for it.
export function HorizonStatus({ children }: { children: ReactNode }) {
  return useHorizonUp() ? (
    <HorizonBelow>
      <p role="status" className="mt-[9vh] text-[14px] text-ink-2">{children}</p>
    </HorizonBelow>
  ) : (
    <p className="grid h-full place-items-center text-[13px] text-ink-3 transition-opacity delay-1000 duration-300 starting:opacity-0">{children}</p>
  )
}

export function Horizon({ entrance = false, children }: { entrance?: boolean; children: ReactNode }) {
  const reduce = useReducedEffectsMotion()
  const [unavailable, setUnavailable] = useState(false)
  const still = reduce || unavailable
  const holds = useRef(0)
  const canvas = useRef<HTMLCanvasElement>(null)
  // up: the stage is on screen. held: something under it still needs it, so
  // it lies beneath that; let go, it covers the app until it has opened.
  const [up, setUp] = useState(entrance)
  const [held, setHeld] = useState(false)
  const [opening, setOpening] = useState(false)
  const booting = useRef(entrance)

  const hold = useCallback(() => {
    holds.current += 1
    setUp(true)
    setHeld(true)
    return () => {
      holds.current -= 1
      setHeld(holds.current > 0)
    }
  }, [])
  const stage = useMemo(() => ({ up, hold }), [up, hold])

  useEffect(() => {
    if (!up || !still || holds.current > 0) return
    booting.current = false
    setOpening(false)
    setUp(false)
  }, [up, still, held])

  useEffect(() => {
    if (!up || still) return
    const surface = canvas.current!
    const light = createAfterglow(surface, { kind: 'launch' })
    if (!light) {
      setUnavailable(true)
      return
    }
    const lost = () => setUnavailable(true)
    surface.addEventListener('webglcontextlost', lost)
    let since = performance.now()
    let openAt = Infinity
    let revealing = false
    let frame = 0

    const tick = (now: number) => {
      const held = holds.current > 0
      if (held && !revealing) openAt = Infinity
      if (!held && openAt === Infinity) openAt = Math.max(now, since + (booting.current ? NAMED_MS : 0))
      if (now >= openAt + OPEN_MS) {
        booting.current = false
        revealing = false
        setOpening(false)
        if (!held) {
          setUp(false)
          return
        }
        since = now
        openAt = Infinity
      }
      const out = between(now, openAt, OPEN_MS)
      if (out > 0 && !revealing) {
        revealing = true
        setOpening(true)
      }
      light.draw(now - since, out)
      frame = requestAnimationFrame(tick)
    }
    tick(since)
    return () => {
      cancelAnimationFrame(frame)
      surface.removeEventListener('webglcontextlost', lost)
      light.dispose()
    }
  }, [up, still])

  return (
    <Stage.Provider value={stage}>
      {up && (!still || held) ? (
        <div
          aria-hidden
          style={{
            backgroundColor: opening && !still ? undefined : NIGHT,
            zIndex: held ? 0 : 120,
          }}
          className={`fixed inset-0 select-none ${opening ? 'pointer-events-none' : ''} ${booting.current ? '' : 'transition-opacity duration-200 starting:opacity-0'}`}
        >
          {still ? (
            <div
              className="absolute inset-x-0 border-b border-[#ffc48d] text-center text-[clamp(64px,12vh,128px)] font-semibold leading-tight tracking-[-0.04em] text-[#fff7ea]"
              style={{ bottom: `${(1 - HORIZON) * 100}%`, background: 'linear-gradient(transparent, #6654de22 65%, #ff903733)' }}
            >
              jaz
            </div>
          ) : <canvas ref={canvas} className="size-full" />}
        </div>
      ) : null}
      {children}
    </Stage.Provider>
  )
}
