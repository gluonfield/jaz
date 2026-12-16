import { Star } from 'lucide-react'
import { type ReactNode, type SVGProps, useEffect, useId, useRef } from 'react'
import type { BotAvatar as Avatar, BotShape } from '@/lib/api/types'
import { BOT_COLORS, type BotMood } from '@/lib/bots'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { eyePath, type FaceGeometry, liveFace, restingEyes } from '@/components/bots/faceMotion'

// The drop at rest, then the outlines its liquid act sloshes through.
const DROP = [
  'M50 4C50 4 86 42 86 63C86 82.9 69.9 99 50 99C30.1 99 14 82.9 14 63C14 42 50 4 50 4Z',
  'M36 8C36 8 84 38 87 62C89 82 71 99 50 99C29 99 12 83 13 63C14 44 36 8 36 8Z',
  'M50 14C50 14 92 48 92 66C92 84.5 73 99 50 99C27 99 8 84.5 8 66C8 48 50 14 50 14Z',
  'M64 8C64 8 86 44 87 63C88 83 71 99 50 99C29 99 11 82 13 62C16 38 64 8 64 8Z',
  'M50 0C50 0 82 40 82 62C82 82.5 67.5 99 50 99C32.5 99 18 82.5 18 62C18 40 50 0 50 0Z',
]

const STAR = 'M0 -13C1.6 -3.2 3.2 -1.6 13 0C3.2 1.6 1.6 3.2 0 13C-1.6 3.2 -3.2 1.6 -13 0C-3.2 -1.6 -1.6 -3.2 0 -13Z'

// Drawn on a 100×100 grid; `eyeLine` is the vertical center of the eye pair
// and `bottom` where the body meets the ground, which squashes about it.
// The eyes are tilted capsules set right of center, so the face glances aside.
// Triangle and hex round their corners with a same-color stroke.
const SHAPES: Record<BotShape, FaceGeometry & { body: (fill: string) => ReactNode }> = {
  circle: { eyeLine: 46, bottom: 96, body: () => <circle cx="50" cy="50" r="46" /> },
  blob: {
    eyeLine: 46,
    bottom: 95,
    body: () => <path d="M56 5c22 2 38 18 38 40 0 16-6 25-8 36-3 13-19 16-34 14C27 92 6 80 6 55 6 26 29 3 56 5z" />,
  },
  squircle: { eyeLine: 46, bottom: 94, body: () => <rect x="6" y="6" width="88" height="88" rx="32" /> },
  pill: { eyeLine: 42, bottom: 96, body: () => <rect x="20" y="4" width="60" height="92" rx="30" /> },
  triangle: {
    eyeLine: 58,
    bottom: 88,
    body: (fill) => <path d="M50 14 88 80H12z" stroke={fill} strokeWidth="16" strokeLinejoin="round" />,
  },
  hex: {
    eyeLine: 46,
    bottom: 95,
    body: (fill) => <path d="m50 11 34 19.5v39L50 89 16 69.5v-39z" stroke={fill} strokeWidth="12" strokeLinejoin="round" />,
  },
  cloud: {
    eyeLine: 54,
    bottom: 82,
    body: () => (
      <>
        <circle cx="32" cy="60" r="22" />
        <circle cx="56" cy="44" r="28" />
        <circle cx="74" cy="62" r="20" />
        <rect x="12" y="56" width="76" height="26" rx="13" />
      </>
    ),
  },
  drop: { eyeLine: 60, bottom: 99, morph: DROP, body: () => <path data-face="shape" data-rest={DROP[0]} d={DROP[0]} /> },
}

// A bot's shape alone, in its colour, for use as a backdrop.
export function BotSilhouette({ avatar, size }: { avatar: Avatar; size: number }) {
  const fill = BOT_COLORS[avatar.color]
  return (
    <svg aria-hidden viewBox="0 0 100 100" width={size} height={size} className="shrink-0 overflow-visible">
      <g fill={fill}>{SHAPES[avatar.shape].body(fill)}</g>
    </svg>
  )
}

// A live face blinks, follows the cursor and animates mood changes when motion
// is enabled; busy, it plays a show with a halo, a glint, sparks and impact lines.
// Those parts move beyond the face's box, hidden ones included, so the face
// never takes the pointer: clicks go to what holds it, never a neighbour.
export function BotAvatar({
  avatar,
  size,
  mood = 'idle',
  live = false,
  completion,
  className = '',
}: {
  avatar: Avatar
  size: number
  mood?: BotMood
  live?: boolean
  completion?: string
  className?: string
}) {
  const fill = BOT_COLORS[avatar.color]
  const shape = SHAPES[avatar.shape]
  const svg = useRef<SVGSVGElement>(null)
  const face = useRef<ReturnType<typeof liveFace> | null>(null)
  const reduced = useReducedEffectsMotion()
  const moving = live && !reduced
  const shaded = size >= 24
  const id = `face-${useId().replace(/[^\w-]/g, '')}`
  useEffect(() => {
    if (!moving || !svg.current) {
      return
    }
    face.current = liveFace(svg.current, shape, mood, size)
    return () => {
      face.current?.stop()
      face.current = null
    }
    // A new face starts from the mood it has; later moods only change it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moving, shape, size])
  useEffect(() => {
    face.current?.setMood(mood)
  }, [mood])
  const completed = useRef(completion)
  useEffect(() => {
    if (completion && completion !== completed.current) {
      face.current?.celebrate()
    }
    completed.current = completion
  }, [completion])
  const eyes = restingEyes(mood)
  return (
    <svg
      ref={svg}
      aria-hidden
      viewBox="0 0 100 100"
      width={size}
      height={size}
      className={`pointer-events-none shrink-0 overflow-visible drop-shadow-[0_0_0.5px_rgb(0_0_0/0.35)] ${className}`}
    >
      {live ? (
        <>
          <circle data-mark="ring" r="50" fill="none" stroke="currentColor" strokeWidth="2" opacity="0" className="text-ink-3" />
          <linearGradient id={`${id}-halo`}>
            {[1, 2, 3, 4, 5].map((n) => <stop key={n} offset={(n - 1) / 4} style={{ stopColor: `var(--color-rainbow-${n})` }} />)}
          </linearGradient>
          <circle data-mark="halo" r="50" fill="none" stroke={`url(#${id}-halo)`} strokeWidth="1.5" vectorEffect="non-scaling-stroke" opacity="0" />
        </>
      ) : null}
      <g data-face="body">
        <g fill={fill}>{shape.body(fill)}</g>
        {shaded || live ? (
          <>
            <mask id={id}>
              <g fill="#fff">{shape.body('#fff')}</g>
            </mask>
            <g mask={`url(#${id})`}>
              {shaded ? (
                <>
                  <ellipse data-face="shade" cx="72" cy="80" rx="48" ry="42" fill="#000" opacity="0.16" />
                  <ellipse data-face="highlight" cx="33" cy="27" rx="19" ry="12" fill="#fff" opacity="0.42" />
                </>
              ) : null}
              {live ? (
                <g transform="rotate(24 50 50)">
                  <rect data-mark="glint" x="-80" y="-40" width="30" height="180" fill="#fff" opacity="0" />
                </g>
              ) : null}
            </g>
          </>
        ) : null}
        <g stroke="#1c1c1f" strokeWidth="7" strokeLinecap="round" fill="none">
          {[47, 67].map((x) => {
            const d = eyePath(eyes, x, shape.eyeLine)
            return <path key={x} data-face="eye" data-rest={d} d={d} />
          })}
        </g>
      </g>
      {live ? (
        <>
          {['fill-rainbow-4', 'fill-rainbow-5', 'fill-rainbow-1'].map((color, index) => (
            <path key={color} data-mark={`spark${index}`} d={STAR} className={color} opacity="0" />
          ))}
          <path
            data-mark="impact"
            d="M-44 6L-58 -4M44 6L58 -4M-48 -14L-62 -18M48 -14L62 -18"
            fill="none"
            stroke="currentColor"
            strokeWidth="7"
            strokeLinecap="round"
            opacity="0"
            className="text-ink-3"
          />
        </>
      ) : null}
    </svg>
  )
}

// One face for a bot; a group overlaps its first two members. `badge` may
// mark it, and the main bot wears a star at the bottom right.
export function BotIcon({ avatars, size, mood, completion, live = false, badge, main = false }: {
  avatars: Avatar[]
  size: number
  mood?: BotMood
  live?: boolean
  completion?: string
  badge?: { title: string; className: string } | null
  main?: boolean
}) {
  const member = Math.round(size * 0.72)
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      {avatars.length < 2 ? (
        <BotAvatar avatar={avatars[0]} size={size} mood={mood} completion={completion} live={live} />
      ) : (
        <>
          <BotAvatar avatar={avatars[0]} size={member} mood={mood} completion={completion} live={live} className="absolute left-0 top-0" />
          <BotAvatar avatar={avatars[1]} size={member} mood={mood} completion={completion} live={live} className="absolute right-0 bottom-0" />
        </>
      )}
      {badge ? (
        <span
          role="img"
          aria-label={badge.title}
          title={badge.title}
          className={`absolute -top-px -right-px rounded-full ring-2 ring-panel ${badge.className}`}
          style={{ width: Math.max(7, Math.round(size * 0.24)), height: Math.max(7, Math.round(size * 0.24)) }}
        />
      ) : null}
      {main ? (
        <span
          title="Main bot"
          className="absolute -right-0.5 -bottom-0.5 grid place-items-center rounded-full bg-accent text-white ring-2 ring-panel"
          style={{ width: Math.round(size * 0.32), height: Math.round(size * 0.32) }}
        >
          <Star size={Math.round(size * 0.19)} fill="currentColor" strokeWidth={0} aria-hidden />
        </span>
      ) : null}
    </span>
  )
}

// The bot's identity centered in the titlebar; it opens and closes the bot's details.
export function BotPill({ avatars, name, open, onToggle }: { avatars: Avatar[]; name: string; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label={`${name} details`}
      aria-expanded={open}
      title={`${open ? 'Hide' : 'Open'} details`}
      onClick={onToggle}
      className="mx-auto flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full bg-surface py-0.5 pr-3 pl-1 text-[13px] font-medium text-ink transition-[background-color,scale] duration-150 hover:bg-surface-2 active:scale-[0.96] pointer-coarse:py-[5px]"
    >
      <BotIcon avatars={avatars} size={22} />
      <span className="truncate">{name}</span>
    </button>
  )
}

// The Bots section icon: an outline face in the icon set's stroke style.
export function BotsGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <rect x="3" y="3" width="18" height="18" rx="7" />
      <path d="M11 9.3l.8 3M14.8 9.3l.8 3" strokeWidth="2.2" />
    </svg>
  )
}
