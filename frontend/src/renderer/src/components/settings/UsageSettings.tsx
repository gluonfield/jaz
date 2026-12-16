import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useMemo, useState } from 'react'
import { UsageChart } from '@/components/settings/UsageChart'
import { ModelTable } from '@/components/settings/UsageModelTable'
import { ShareBar, ShareLegend } from '@/components/settings/UsageShare'
import { UsageWindowFilter } from '@/components/settings/UsageWindowFilter'
import { SettingsCard, SettingsHeader } from '@/components/settings/SettingsCard'
import { Skeleton } from '@/components/ui/Skeleton'
import { agentSettingsQuery } from '@/lib/api/settings'
import { evaluateSpendStatus, formatUsageMonth, type CloudUsageSummary, usageSummaryQuery } from '@/lib/api/cloudUsage'
import { dailyUsageQuery } from '@/lib/api/sessions'
import type { AgentSettings, DailyUsage } from '@/lib/api/types'
import { useHasCloud } from '@/lib/cloudSession'
import { useIsCloud } from '@/lib/connection'
import { formatTokens } from '@/lib/format/tokens'
import { type ModelPricing, openRouterModelsQuery } from '@/lib/models'
import { buildPricingIndex, formatUsd, priceModels } from '@/lib/usageCost'
import {
  sumCategoryUsage,
  sumModelUsage,
  sumUsage,
  totalUsageTokens,
  type UsageBucket,
  usageBuckets,
  usageUnit,
} from '@/lib/usageDaily'
import { activitySeries, agentSeries } from '@/lib/usageSeries'
import type { UsageWindow } from '@/lib/usageWindow'

export function UsageSettings() {
  const isPrimaryCloud = useIsCloud()
  const hasCloud = useHasCloud()
  const [window, setWindow] = useState<UsageWindow>({ days: 30 })
  const [changed, setChanged] = useState(false)
  const usage = useQuery({ ...dailyUsageQuery(window), enabled: !isPrimaryCloud })
  const cloudSummary = useQuery({ ...usageSummaryQuery, enabled: hasCloud })
  const agentSettings = useQuery({ ...agentSettingsQuery, enabled: !isPrimaryCloud })
  const openRouter = useQuery({ ...openRouterModelsQuery, enabled: !isPrimaryCloud })
  const pricing = useMemo(() => buildPricingIndex(openRouter.data?.models ?? []), [openRouter.data])

  return (
    <section>
      <SettingsHeader title="Usage">
        {isPrimaryCloud ? null : (
          <UsageWindowFilter
            window={window}
            onChange={(next) => {
              setWindow(next)
              setChanged(true)
            }}
          />
        )}
      </SettingsHeader>

      {hasCloud ? (
        cloudSummary.isPending ? (
          <Skeleton className="mt-6 h-14" />
        ) : cloudSummary.isError ? (
          <p className="mt-6 text-[13px] text-danger">{cloudSummary.error.message}</p>
        ) : (
          <CloudSpend summary={cloudSummary.data} />
        )
      ) : null}

      {isPrimaryCloud ? null : usage.isPending ? (
        <UsageSkeleton />
      ) : usage.isError ? (
        <p className="mt-6 text-[13px] text-danger">{usage.error.message}</p>
      ) : (
        <UsagePanel
          key={JSON.stringify(window)}
          days={usage.data}
          pricing={pricing}
          agentSettings={agentSettings.data}
          animate={changed}
        />
      )}
    </section>
  )
}

function CloudSpend({ summary }: { summary: CloudUsageSummary }) {
  const status = evaluateSpendStatus(summary)
  const month = formatUsageMonth(summary.month_start)
  return (
    <SettingsCard className="mt-6 flex flex-wrap items-center justify-between gap-2 p-3.5">
      <div>
        <p className="text-[13px] font-medium text-ink">Monthly cloud spend{month ? ` · ${month}` : ''}</p>
        {status ? (
          <p className={`mt-0.5 text-[12px] ${status.level === 'exceeded' ? 'text-danger' : 'text-accent-strong'}`}>{status.message}</p>
        ) : null}
      </div>
      <div className="flex items-center gap-4 text-[13px] text-ink-2 tabular-nums">
        <span>
          You <span className="text-ink">${summary.user_spent_usd.toFixed(2)}</span>
          {summary.user_monthly_cap_usd ? ` / $${summary.user_monthly_cap_usd.toFixed(2)}` : ''}
        </span>
        <span>
          Org <span className="text-ink">${summary.org_spent_usd.toFixed(2)}</span>
          {summary.org_monthly_cap_usd ? ` / $${summary.org_monthly_cap_usd.toFixed(2)}` : ''}
        </span>
      </div>
    </SettingsCard>
  )
}

function UsageSkeleton() {
  return (
    <>
      <div className="mt-6 flex gap-12">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-12 w-24" />
        ))}
      </div>
      <Skeleton className="mt-8 h-[208px]" />
    </>
  )
}

function UsagePanel({
  days,
  pricing,
  agentSettings,
  animate,
}: {
  days: DailyUsage[]
  pricing: Map<string, ModelPricing>
  agentSettings?: AgentSettings
  animate: boolean
}) {
  const unit = usageUnit(days.length)
  const buckets = useMemo(() => usageBuckets(days, unit), [days, unit])
  const activities = useMemo(() => activitySeries(sumCategoryUsage(days)), [days])
  const models = useMemo(() => sumModelUsage(days), [days])
  const agents = useMemo(() => agentSeries(models), [models])
  const { rows, summary } = useMemo(() => priceModels(models, pricing, agentSettings), [agentSettings, models, pricing])
  const total = sumUsage(days)
  const tokens = totalUsageTokens(total)
  const inputWithCache = total.input_tokens ?? 0
  const priced = summary.priced > 0

  function costOf(bucket: UsageBucket): string | null {
    const cost = priceModels(bucket.models, pricing, agentSettings).summary
    return cost.priced > 0 ? formatUsd(cost.total) : null
  }

  return (
    <>
      <dl className="mt-6 flex flex-wrap gap-x-12 gap-y-4">
        <Stat label="Tokens" value={formatTokens(tokens)} />
        {days.length > 1 ? <Stat label="Per day" value={formatTokens(Math.round(tokens / days.length))} /> : null}
        {priced ? <Stat label="Est. cost" value={formatUsd(summary.total)} /> : null}
        {inputWithCache > 0 ? (
          <Stat label="Cache hit rate" value={`${Math.round(((total.cached_input_tokens ?? 0) / inputWithCache) * 100)}%`} />
        ) : null}
      </dl>

      {tokens === 0 ? (
        <p className="mt-8 text-[13px] text-ink-3">No usage in this period.</p>
      ) : (
        <>
          {buckets.length > 1 ? (
            <div className="mt-8">
              <UsageChart buckets={buckets} unit={unit} activities={activities} costOf={costOf} animate={animate} />
            </div>
          ) : null}
          <div className="mt-5">
            <ShareLegend items={activities} />
          </div>

          {agents.length > 0 ? (
            <UsageSection title="Agents">
              <ShareBar items={agents} />
              <div className="mt-3">
                <ShareLegend items={agents} />
              </div>
            </UsageSection>
          ) : null}

          {rows.length > 0 ? (
            <UsageSection title="Models">
              <ModelTable rows={rows} />
            </UsageSection>
          ) : null}

          <p className="mt-8 text-[12px] text-pretty text-ink-3">
            Tokens are input plus output. Cache reads are excluded; cache writes count as input.
            {priced ? ' Cost is an estimate at OpenRouter list prices, not a subscription bill.' : ''}
          </p>
        </>
      )}
    </>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[12px] text-ink-3">{label}</dt>
      <dd className="mt-1 text-[22px] leading-7 font-medium tracking-[-0.01em] text-ink tabular-nums">{value}</dd>
    </div>
  )
}

function UsageSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="mb-3 text-[13px] font-medium text-ink">{title}</h2>
      {children}
    </section>
  )
}
