import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { UsageSettings } from '@/components/settings/UsageSettings'
import type { DailyUsage, UsageTotals } from '@/lib/api/types'
import { openRouterModelsQuery } from '@/lib/models'

// The real Usage page at the Settings width, served six months of seeded
// history shaped like a heavy Jaz week: bots and chat on Antigravity, Codex
// and Claude, with nine models of which only one has list pricing.
const MODELS = [
  { agent: 'antigravity', model_provider: 'antigravity', model: 'gemini-4-neon', share: 0.43, cache: 7, write: 0 },
  { agent: 'codex', model_provider: 'openai', model: 'gpt-6.3-astra', share: 0.24, cache: 70, write: 0 },
  { agent: 'codex', model_provider: 'openai', model: 'gpt-6.2-sol', share: 0.11, cache: 65, write: 0 },
  { agent: 'claude', model_provider: 'anthropic', model: 'claude-opus-5-5', share: 0.08, cache: 20, write: 0.3 },
  { agent: 'codex', model_provider: 'openai', model: 'gpt-6.1-sol', share: 0.05, cache: 40, write: 0 },
  { agent: 'codex', model_provider: 'openai', model: 'gpt-6-luna', share: 0.03, cache: 30, write: 0 },
  { agent: 'grok', model_provider: 'xai', model: 'grok-5-fast-reasoning', share: 0.02, cache: 10, write: 0 },
  { agent: 'claude', model_provider: 'anthropic', model: 'claude-sonnet-5-5', share: 0.02, cache: 20, write: 0.3 },
  { agent: 'opencode', model_provider: 'openrouter', model: 'qwen/qwen4-coder-plus', share: 0.02, cache: 5, write: 0 },
]
const ACTIVITIES = [
  ['bot', 0.71],
  ['chat', 0.22],
  ['memory_search', 0.03],
  ['loop_run', 0.03],
  ['memory_dream', 0.01],
] as const
const FIRST = '2026-06-20'
const TODAY = '2026-12-16'

let seed = 7
function random(): number {
  seed = (seed * 16_807) % 2_147_483_647
  return seed / 2_147_483_647
}

function dates(from: string, to: string): string[] {
  const out: string[] = []
  for (const date = new Date(`${from}T00:00:00Z`); date <= new Date(`${to}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + 1)) {
    out.push(date.toISOString().slice(0, 10))
  }
  return out
}

function scale(usage: UsageTotals, factor: number): UsageTotals {
  return Object.fromEntries(Object.entries(usage).map(([key, value]) => [key, Math.round(value * factor)]))
}

function add(total: UsageTotals, usage: UsageTotals): UsageTotals {
  for (const [key, value] of Object.entries(usage) as [keyof UsageTotals, number][]) {
    total[key] = (total[key] ?? 0) + value
  }
  return total
}

const history: DailyUsage[] = dates(FIRST, TODAY).map((date, index, all) => {
  const total = (2_000_000 + (index / all.length) ** 2 * 30_000_000) * (0.45 + random())
  const models = MODELS.map(({ share, cache, write, ...model }) => {
    const output = total * share * 0.1
    const input = total * share - output
    return {
      ...model,
      usage: scale({ input_tokens: input * (1 + cache), cached_input_tokens: input * cache, cached_write_tokens: input * write, output_tokens: output }, 1),
    }
  })
  const usage = models.reduce<UsageTotals>((sum, model) => add(sum, model.usage), {})
  return { date, usage, models, categories: ACTIVITIES.map(([category, share]) => ({ category, usage: scale(usage, share) })), session_count: 4 }
})

function window(days: string | null): DailyUsage[] {
  if (days === 'all') return history
  const span = dates('2025-01-01', TODAY).slice(-Number(days))
  const byDate = new Map(history.map((day) => [day.date, day]))
  return span.map((date) => byDate.get(date) ?? { date, usage: {}, session_count: 0 })
}

globalThis.fetch = async (input) => {
  const url = new URL(String(input), location.href)
  return url.pathname === '/v1/usage/daily'
    ? Response.json({ days: window(url.searchParams.get('days')) })
    : new Response('{}', { status: 404 })
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

createRoot(document.body).render(
  <QueryClientProvider client={client}>
    <div className="min-h-screen bg-bg text-ink">
      <div className="mx-auto max-w-[920px] px-10 py-8">
        <UsageSettings />
      </div>
    </div>
  </QueryClientProvider>,
)

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

async function until<T>(read: () => T | null | undefined | false): Promise<T> {
  for (let tries = 0; tries < 600; tries++) {
    const value = read()
    if (value) return value
    await frame()
  }
  throw new Error(`timed out waiting for ${read}`)
}

const text = (element: Element | null | undefined) => element?.textContent?.trim() ?? ''
const box = (element: Element) => element.getBoundingClientRect()

// Picks a period from the header's menu the way a person does.
async function period(label: string) {
  const trigger = await until(() => document.querySelector<HTMLButtonElement>('[aria-label="Usage period"]'))
  trigger.click()
  const option = await until(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => text(item) === label))
  option.click()
  await until(() => text(trigger).startsWith(label) && document.querySelector('dl') && !document.querySelector('.animate-pulse'))
  await frame()
}

// How the page lays out a period: bars and the width they span, the figures
// it shows, and whether any model name is cut short.
function layout() {
  const bars = [...document.querySelectorAll('[data-bar]')]
  const plot = bars[0]?.parentElement
  const filled = bars.filter((bar) => bar.firstElementChild)
  const names = [...document.querySelectorAll('tbody th div:first-child')]
  return {
    bars: bars.length,
    colors: [...new Set(filled.flatMap((bar) => [...bar.firstElementChild!.children].map((segment) => getComputedStyle(segment).backgroundColor)))],
    span: plot && filled.length ? Math.round(((box(filled.at(-1)!.firstElementChild!).right - box(filled[0].firstElementChild!).left) / box(plot).width) * 100) : 0,
    stats: [...document.querySelectorAll('dt')].map(text),
    columns: [...document.querySelectorAll('thead th')].map(text),
    clipped: names.filter((name) => name.scrollWidth > name.clientWidth).map(text),
    tableFits: names.length > 0 && document.querySelector('table')!.parentElement!.scrollWidth <= document.querySelector('table')!.parentElement!.clientWidth,
  }
}

// The centre of bar `index`, where a person would point at it.
function bar(index: number) {
  const rect = box(document.querySelectorAll('[data-bar]')[index].firstElementChild!)
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.bottom - 4) }
}

// The tooltip beside bar `index`, and whether it hides that bar.
function tooltip(index: number) {
  const tip = document.querySelector('[role="status"]')
  if (!tip) return null
  const a = box(tip)
  const b = box(document.querySelectorAll('[data-bar]')[index].firstElementChild!)
  return { text: text(tip), coversBar: a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom }
}

function price() {
  client.setQueryData(openRouterModelsQuery.queryKey, {
    models: [{ value: 'qwen/qwen4-coder-plus', label: 'Qwen4 Coder Plus', pricing: { input: 4e-7, output: 1.6e-6, cacheRead: 1e-7, cacheWrite: 0 } }],
    defaultModel: undefined,
  })
  return frame()
}

Object.assign(globalThis, { period, layout, bar, tooltip, price, until, frame })
