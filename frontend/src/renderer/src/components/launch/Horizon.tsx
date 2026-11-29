import { type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useColorTheme } from '@/lib/appearanceScheme'
import { clientRuntime } from '@/lib/clientRuntime'
import { devPreview } from '@/lib/devPreview'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { GROUND, HORIZON, OPEN_MS, RIM_RADIUS, between, bursting, createFrameLight, easeOut, lerp, mix, rgb, rim } from '@/lib/frameLight'

// The launch stage: night, with one line of light across the window and the
// wordmark risen behind it. The line is a frame with no height; once nothing
// holds the stage, it bursts open to the window's rim onto the app.

const NIGHT = '#0b0a10'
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
export function HorizonBelow({ children }: { children: ReactNode }) {
  useHorizon()
  return (
    <div
      className="night fixed inset-x-0 bottom-0 overflow-y-auto px-6 pb-8 text-ink transition-opacity delay-500 duration-500 starting:opacity-0"
      style={{ top: `calc(${HORIZON * 100}% + 24px)` }}
    >
      <div className="mx-auto flex w-full max-w-[340px] flex-col items-center">{children}</div>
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
      <p className="text-[13px] text-ink-3">{children}</p>
    </HorizonBelow>
  ) : (
    <p className="grid h-full place-items-center text-[13px] text-ink-3 transition-opacity delay-1000 duration-300 starting:opacity-0">{children}</p>
  )
}

// The theme as light: the nebula's cool tone.
function readCool() {
  const style = getComputedStyle(document.documentElement)
  return rgb(`oklch(0.62 ${0.2 * Number(style.getPropertyValue('--tint'))} ${style.getPropertyValue('--hue')})`)
}

export function Horizon({ entrance = false, children }: { entrance?: boolean; children: ReactNode }) {
  const reduce = useReducedEffectsMotion()
  const color = useColorTheme()
  const holds = useRef(0)
  const canvas = useRef<HTMLCanvasElement>(null)
  const word = useRef<HTMLSpanElement>(null)
  const cool = useRef<number[]>(undefined)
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
    cool.current = readCool()
  }, [color])

  useEffect(() => {
    if (!up) return
    const light = createFrameLight(canvas.current!)
    const span = (ms: number) => (reduce ? 1 : ms)
    let since = performance.now()
    let openAt: number | null = null
    let spoken = ''
    let begun = false
    let frame = 0

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      const held = holds.current > 0
      if (!held) openAt ??= Math.max(now, since + (booting.current ? span(NAMED_MS) : 0))
      else if (openAt !== null && now < openAt) openAt = null
      if (openAt !== null && now >= openAt + span(OPEN_MS)) {
        booting.current = false
        setOpening(false)
        if (!held) {
          cancelAnimationFrame(frame)
          setUp(false)
          return
        }
        since = now
        openAt = null
        begun = false
      }
      const out = openAt === null ? 0 : between(now, openAt, span(OPEN_MS))
      if (out > 0 && !begun) setOpening(true)
      begun = out > 0
      const t = now - since

      const lineY = window.innerHeight * (HORIZON - 0.5)
      const drawn = (window.innerWidth / 2 - 1.5) * easeOut(between(t, 60, span(800)))
      const opens = bursting(out)
      const rect = mix(rim(), [0, lineY, drawn, 0], opens.closed)

      const leaving = openAt === null ? 0 : between(now, openAt, span(100))
      const rise = reduce ? 0 : 114 * (1 - easeOut(between(t, 320, 900)))
      const say = `opacity:${1 - leaving};transform:translateY(${rise}px)`
      if (say !== spoken) word.current!.style.cssText = say
      spoken = say

      light?.draw(reduce ? 0 : t / 1000, {
        rect,
        radius: lerp(RIM_RADIUS, 0, opens.closed),
        veil: opens.glow,
        ground: GROUND,
        open: opens.open,
        glow: between(t, 0, span(140)) * opens.glow,
        bloom: opens.bloom,
        spread: opens.spread,
        dust: Math.max(opens.bloom, 0.12 * opens.closed),
        field: easeOut(between(t, 150, span(1500))),
        horizon: [lerp(rect[1] - rect[3], lineY, opens.closed), 1],
        sweepRate: 2.2,
        cool: cool.current,
      })
    }
    frame = requestAnimationFrame(tick)
    const resize = () => light?.resize()
    window.addEventListener('resize', resize)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', resize)
    }
  }, [up, reduce])

  return (
    <Stage.Provider value={stage}>
      {up ? (
        <div
          aria-hidden
          style={{
            backgroundColor: opening ? undefined : NIGHT,
            zIndex: held ? 0 : 120,
          }}
          className={`fixed inset-0 select-none ${opening ? 'pointer-events-none' : ''} ${booting.current ? '' : 'transition-opacity duration-200 starting:opacity-0'}`}
        >
          <canvas ref={canvas} className="size-full" />
          <div className="absolute inset-x-0 h-[112px] overflow-hidden" style={{ top: `calc(${HORIZON * 100}% - 116px)` }}>
            <span ref={word} className="block text-center text-[84px] font-semibold leading-[112px] tracking-[-0.04em] text-[#fff7ea] opacity-0">
              jaz
            </span>
          </div>
        </div>
      ) : null}
      {children}
    </Stage.Provider>
  )
}
