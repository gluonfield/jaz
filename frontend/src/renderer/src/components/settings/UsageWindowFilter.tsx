import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { usageDateKey } from '@/lib/usageDaily'
import { recentUsageRange, usageRangeError, type UsageWindow } from '@/lib/usageWindow'

const presets = [
  { value: '1', label: 'Today' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '182', label: 'Last 6 months' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range' },
]

export function UsageWindowFilter({
  window,
  onChange,
}: {
  window: UsageWindow
  onChange: (window: UsageWindow) => void
}) {
  const [draft, setDraft] = useState(() => recentUsageRange(30))
  const error = usageRangeError(draft)
  const today = usageDateKey(new Date())
  const dateField = 'h-7 w-36! min-w-0 py-0 text-[12px]'

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {'days' in window ? null : (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!error) onChange(draft)
          }}
        >
          <Input
            aria-label="Start date"
            type="date"
            required
            max={today}
            value={draft.start}
            onChange={(event) => setDraft({ ...draft, start: event.target.value })}
            className={dateField}
          />
          <span className="text-[12px] text-ink-3">to</span>
          <Input
            aria-label="End date"
            type="date"
            required
            max={today}
            value={draft.end}
            onChange={(event) => setDraft({ ...draft, end: event.target.value })}
            className={dateField}
          />
          <Button type="submit" variant="soft" size="sm" disabled={!!error}>Apply</Button>
        </form>
      )}
      <Select
        aria-label="Usage period"
        value={'days' in window ? String(window.days) : 'custom'}
        options={presets}
        onChange={(value) => {
          if (value === 'custom') {
            const range = 'days' in window ? recentUsageRange(window.days === 'all' ? 30 : window.days) : window
            setDraft(range)
            onChange(range)
          } else {
            onChange({ days: value === 'all' ? 'all' : Number(value) })
          }
        }}
      />
      {'days' in window || !error ? null : <p role="alert" className="w-full text-right text-[12px] text-danger">{error}</p>}
    </div>
  )
}
