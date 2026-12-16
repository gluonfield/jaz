import { motion, useReducedMotion } from 'motion/react'
import { type KeyboardEvent, useRef, useState } from 'react'
import type { ShareItem } from '@/components/settings/UsageShare'
import { formatTokens } from '@/lib/format/tokens'
import { USAGE_OTHER_COLOR, USAGE_SERIES_COLORS } from '@/lib/usageColors'
import {
  formatUsageDate,
  inputTokens,
  totalUsageTokens,
  usageAxisMax,
  type UsageBucket,
  type UsageCategoryTotals,
  type UsageUnit,
} from '@/lib/usageDaily'

const PLOT_HEIGHT = 184
const TOOLTIP_WIDTH = 224
const MAX_AXIS_LABELS = 8
const EASE_OUT = [0.23, 1, 0.32, 1] as const

// Each activity keeps its colour whatever its rank, so a bar segment and its
// legend entry match in every period.
const ACTIVITIES: Record<string, { label: string; color: string }> = {
  chat: { label: 'Chat', color: USAGE_SERIES_COLORS[0] },
  bot: { label: 'Bot', color: USAGE_SERIES_COLORS[1] },
  loop_run: { label: 'Loops', color: USAGE_SERIES_COLORS[2] },
  memory_search: { label: 'Memory Search', color: USAGE_SERIES_COLORS[3] },
  memory_dream: { label: 'Memory Dream', color: USAGE_SERIES_COLORS[4] },
  memory_source: { label: 'Memory Capture', color: USAGE_SERIES_COLORS[5] },
  browser_task: { label: 'Legacy Browser Agent', color: USAGE_OTHER_COLOR },
}

function activity(category: string): { label: string; color: string } {
  return ACTIVITIES[category] ?? { label: category.charAt(0).toUpperCase() + category.slice(1), color: USAGE_OTHER_COLOR }
}

export function activityShare(categories: UsageCategoryTotals[]): ShareItem[] {
  return categories
    .map((category) => ({ key: category.category, total: totalUsageTokens(category.usage), ...activity(category.category) }))
    .filter((item) => item.total > 0)
}

// Bars stack each period's activities in the order of the whole range, largest
// at the base, so a colour holds its place from bar to bar.
export function UsageChart({
  buckets,
  unit,
  activities,
  costOf,
  animate,
}: {
  buckets: UsageBucket[]
  unit: UsageUnit
  activities: ShareItem[]
  costOf: (bucket: UsageBucket) => string | null
  animate: boolean
}) {
  const reduceMotion = useReducedMotion()
  const plot = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<{ index: number; width: number } | null>(null)
  const count = buckets.length
  const axisMax = usageAxisMax(Math.max(...buckets.map((bucket) => totalUsageTokens(bucket.usage))))
  const labelStep = Math.ceil(count / MAX_AXIS_LABELS)
  // Narrow slots right-align the newest label so it never spills past the plot.
  const pinLastLabel = count > 14
  const grow = animate && !reduceMotion

  function show(index: number) {
    setActive({ index: Math.max(0, Math.min(count - 1, index)), width: plot.current?.clientWidth ?? 0 })
  }

  function onKeyDown(event: KeyboardEvent) {
    const current = active?.index ?? count - 1
    const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: count - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    show(next)
  }

  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
      <div className="relative min-w-8" style={{ height: PLOT_HEIGHT }} aria-hidden>
        {[0, axisMax / 2, axisMax].map((tick) => (
          <span
            key={tick}
            className="absolute right-0 translate-y-1/2 text-[11px] leading-none text-ink-3 tabular-nums"
            style={{ bottom: `${(tick / axisMax) * 100}%` }}
          >
            {axisLabel(tick)}
          </span>
        ))}
      </div>

      <div
        ref={plot}
        tabIndex={0}
        aria-label={`Tokens per ${unit} from ${bucketTitle(buckets[0], unit)} to ${bucketTitle(buckets[count - 1], unit)}. Use the arrow keys to read each ${unit}.`}
        onKeyDown={onKeyDown}
        onFocus={() => show(count - 1)}
        onBlur={() => setActive(null)}
        onMouseLeave={() => setActive(null)}
        className="relative rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-4 focus-visible:ring-offset-bg"
        style={{ height: PLOT_HEIGHT }}
      >
        {[0, 0.5, 1].map((fraction) => (
          <div key={fraction} className="absolute inset-x-0 border-t border-border" style={{ bottom: `${fraction * 100}%` }} />
        ))}
        <div className="absolute inset-0 flex">
          {buckets.map((bucket, index) => {
            const total = totalUsageTokens(bucket.usage)
            const height = Math.max(2, (total / axisMax) * PLOT_HEIGHT)
            return (
              <div
                key={bucket.start}
                data-bar
                className="relative isolate flex h-full flex-1 items-end"
                style={{ paddingInline: `${15 / count}%` }}
                onMouseEnter={() => show(index)}
              >
                {total > 0 ? (
                  <motion.div
                    initial={grow ? { transform: 'scaleY(0)' } : false}
                    animate={{ transform: 'scaleY(1)' }}
                    transition={{ duration: 0.32, ease: EASE_OUT, delay: Math.min(index * 0.012, 0.18) }}
                    className="flex w-full origin-bottom flex-col-reverse gap-0.5 overflow-hidden rounded-t-[4px]"
                    style={{ height }}
                  >
                    {barSegments(bucket, activities, height).map((segment) => (
                      <span key={segment.key} style={{ flex: `${segment.total} 1 0`, background: segment.color }} />
                    ))}
                  </motion.div>
                ) : null}
                {active?.index === index ? <div className="absolute inset-0 -z-10 rounded-[6px] bg-ink/[0.06]" /> : null}
              </div>
            )
          })}
        </div>
        {active ? (
          <UsageTooltip
            bucket={buckets[active.index]}
            unit={unit}
            activities={activities}
            cost={costOf(buckets[active.index])}
            left={tooltipLeft(active.index, count, active.width)}
          />
        ) : null}
      </div>

      <div />
      <div className="relative mt-2 h-4 text-[11px] leading-4 whitespace-nowrap text-ink-3" aria-hidden>
        {buckets.map((bucket, index) => {
          if ((count - 1 - index) % labelStep !== 0) return null
          const pinned = pinLastLabel && index === count - 1
          return (
            <span
              key={bucket.start}
              className={`absolute ${pinned ? 'right-0' : '-translate-x-1/2'}`}
              style={pinned ? undefined : { left: `${((index + 0.5) / count) * 100}%` }}
            >
              {axisDate(bucket, unit)}
            </span>
          )
        })}
      </div>
    </div>
  )
}

function UsageTooltip({
  bucket,
  unit,
  activities,
  cost,
  left,
}: {
  bucket: UsageBucket
  unit: UsageUnit
  activities: ShareItem[]
  cost: string | null
  left: number
}) {
  const cacheRead = bucket.usage.cached_input_tokens ?? 0
  const rows = activities.flatMap((item) => {
    const total = categoryTotal(bucket, item.key)
    return total > 0 ? [{ ...item, total }] : []
  })
  return (
    <div
      role="status"
      className="pointer-events-none absolute top-0 z-tooltip rounded-control bg-bg px-3 py-2.5 text-[12px] text-ink shadow-raised ring-1 ring-border/70"
      style={{ left, width: TOOLTIP_WIDTH }}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-ink-2">{bucketTitle(bucket, unit)}</span>
        <span className="font-medium tabular-nums">{formatTokens(totalUsageTokens(bucket.usage))}</span>
      </div>
      {rows.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {rows.map((row) => (
            <li key={row.key} className="flex items-center gap-2">
              <span className="h-[3px] w-2.5 shrink-0 rounded-full" style={{ background: row.color }} />
              <span className="min-w-0 flex-1 truncate text-ink-2">{row.label}</span>
              <span className="font-medium tabular-nums">{formatTokens(row.total)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 border-t border-border pt-2 text-ink-3">
        <dt>Input</dt>
        <dd className="text-right text-ink-2 tabular-nums">{formatTokens(inputTokens(bucket.usage))}</dd>
        <dt>Output</dt>
        <dd className="text-right text-ink-2 tabular-nums">{formatTokens(bucket.usage.output_tokens ?? 0)}</dd>
        {cacheRead > 0 ? (
          <>
            <dt>Cache read</dt>
            <dd className="text-right text-ink-2 tabular-nums">{formatTokens(cacheRead)}</dd>
          </>
        ) : null}
        {cost ? (
          <>
            <dt>Est. cost</dt>
            <dd className="text-right text-ink-2 tabular-nums">{cost}</dd>
          </>
        ) : null}
      </dl>
    </div>
  )
}

// Segments too thin to read beside their 2px gap fold away; the tooltip still
// lists them.
function barSegments(bucket: UsageBucket, activities: ShareItem[], height: number): ShareItem[] {
  const total = totalUsageTokens(bucket.usage)
  return activities.flatMap((item, index) => {
    const value = categoryTotal(bucket, item.key)
    return value > 0 && (index === 0 || (value / total) * height >= 3) ? [{ ...item, total: value }] : []
  })
}

function categoryTotal(bucket: UsageBucket, category: string): number {
  const match = bucket.categories.find((entry) => entry.category === category)
  return match ? totalUsageTokens(match.usage) : 0
}

// Beside the hovered bar, on whichever side has room, so it never covers it.
function tooltipLeft(index: number, count: number, width: number): number {
  const slot = width / count
  const right = (index + 1) * slot + 8
  if (right + TOOLTIP_WIDTH <= width) return right
  return Math.max(0, index * slot - 8 - TOOLTIP_WIDTH)
}

function axisLabel(tokens: number): string {
  return formatTokens(tokens).replace(/\.?0+(?=[kMB]$)/, '')
}

function axisDate(bucket: UsageBucket, unit: UsageUnit): string {
  if (unit !== 'month') return formatUsageDate(bucket.start, { month: 'short', day: 'numeric' })
  return bucket.start.slice(5, 7) === '01'
    ? formatUsageDate(bucket.start, { year: 'numeric' })
    : formatUsageDate(bucket.start, { month: 'short' })
}

function bucketTitle(bucket: UsageBucket, unit: UsageUnit): string {
  if (bucket.start === bucket.end) return formatUsageDate(bucket.start, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  if (unit === 'month') return formatUsageDate(bucket.start, { month: 'long', year: 'numeric' })
  return `${formatUsageDate(bucket.start, { month: 'short', day: 'numeric' })} – ${formatUsageDate(bucket.end)}`
}
