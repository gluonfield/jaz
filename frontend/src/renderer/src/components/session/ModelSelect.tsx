import { ChevronDown, Search, Zap } from 'lucide-react'
import { MotionConfig } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { AgentLogo, hasAgentLogo } from '@/components/acp/AgentLogo'
import { ReasoningEffortSlider } from '@/components/acp/ReasoningEffortSlider'
import { AgentTabs, agentTabsWidth, useAgentSwipe, type AgentChoice } from '@/components/session/AgentTabs'
import { Pop, Roll, Tick, useDirection, usePickerTrigger } from '@/components/session/pickerMotion'
import { Button } from '@/components/ui/Button'
import { Popover } from '@/components/ui/Popover'
import { SwitchTrack } from '@/components/ui/Switch'
import { agentLabel } from '@/lib/agentLabel'
import type { ReasoningEffortOption } from '@/lib/api/types'
import type { FastModeControl } from '@/lib/agentConfig'
import type { ModelPickerOption, ModelSelection } from '@/lib/modelPicker'
import { filterModelSuggestions, modelSuggestionFor, modelSuggestionLabel } from '@/lib/modelSuggestion'
import { reasoningEffortLabel } from '@/lib/reasoningEfforts'

function ModelList({
  models,
  selected,
  loading,
  disabled,
  onPick,
}: {
  models: ModelPickerOption[]
  selected?: ModelPickerOption
  loading?: boolean
  disabled?: boolean
  onPick: (model: ModelPickerOption) => void
}) {
  const [query, setQuery] = useState('')
  const grouped = models.some((model) => model.group)
  const matches = filterModelSuggestions(models, query)
  const first = matches.find((model) => !model.unavailable)
  const current = selected && !selected.unavailable && matches.includes(selected) ? selected : first
  const groups = Map.groupBy(matches, (model) => model.group)

  return (
    <div
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
        if (!rows.length) return
        const index = rows.findIndex((row) => row === document.activeElement)
        const step = event.key === 'ArrowDown' ? 1 : -1
        const start = index === -1 && step < 0 ? 0 : index
        rows[(start + step + rows.length) % rows.length]?.focus()
      }}
    >
      {grouped ? (
        <label className="mx-1 mb-1.5 flex h-8 items-center gap-2 rounded-control bg-surface-2 px-2.5 text-ink-2 focus-within:ring-1 focus-within:ring-ink/20">
          <Search size={14} aria-hidden />
          <input
            type="search"
            aria-label="Search models and providers"
            placeholder="Search models and providers"
            className="w-full min-w-0 bg-transparent text-[12px] text-ink outline-none placeholder:text-ink-3"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && current && !disabled && !event.nativeEvent.isComposing) {
                event.preventDefault()
                onPick(current)
              }
            }}
          />
        </label>
      ) : null}
      <div role="menu" aria-label="Models" className={`overflow-x-hidden overflow-y-auto px-1 ${grouped ? 'h-72 max-h-[calc(100dvh-16rem)]' : 'h-40'}`}>
        {[...groups].map(([name, entries]) => (
          <div key={name ?? ''} role="group" aria-label={name}>
            {name ? (
              <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2 px-2.5 py-1.5 text-[12px] font-medium text-ink">
                <span className="flex items-center gap-2">
                  <AgentLogo agent={name} size={14} />
                  {name}
                </span>
                {entries[0].unavailable ? (
                  <span className="text-[11px] font-normal leading-4 text-balance text-ink-2">{entries[0].unavailable}</span>
                ) : null}
              </div>
            ) : null}
            {entries.filter((model) => !model.unavailable).map((model) => {
              const on = model === selected
              return (
                <button
                  key={model.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={on}
                  tabIndex={current === model ? 0 : -1}
                  disabled={disabled}
                  onClick={() => onPick(model)}
                  className={`flex h-8 w-full items-center gap-2 rounded-control pr-2.5 text-left text-[12px] transition-colors hover:bg-surface-2 ${name ? 'pl-8' : 'pl-2.5'} ${on ? 'bg-ink/8 font-medium text-ink' : 'text-ink-2'}`}
                >
                  <span className="min-w-0 flex-1 truncate">{model.label}</span>
                  <Tick on={on} />
                </button>
              )
            })}
          </div>
        ))}
        {matches.length ? null : (
          <div role="status" className="h-7 px-2.5 text-[12px] leading-7 text-ink-3">
            {loading ? 'Loading models…' : query ? 'No matching models' : 'No models'}
          </div>
        )}
      </div>
    </div>
  )
}

export function ModelSelect({
  value,
  effort,
  suggestions,
  effortOptions,
  modelOnly = false,
  agent,
  loading,
  modelError,
  disabled,
  fastMode,
  placement,
  align,
  onChange,
}: {
  value: string
  effort: string
  suggestions: ModelPickerOption[]
  effortOptions: ReasoningEffortOption[]
  modelOnly?: boolean
  // Puts the agent's logo on the button and, with several options, agent tabs in the picker.
  agent?: AgentChoice
  modelError?: string
  loading?: boolean
  disabled?: boolean
  fastMode?: FastModeControl
  placement?: 'above' | 'below'
  align?: 'start' | 'end'
  onChange: (selection: ModelSelection) => void
}) {
  const tabs = agent && agent.options.length > 1 ? agent : undefined
  const activeAgentItem = agent?.items?.find((item) => item.id === agent.value)
  const activeAgentLogo = activeAgentItem?.logoAgent || agent?.value || ''
  const activeAgentLabel = activeAgentItem?.label || (agent ? agentLabel(agent.value) : '')
  disabled ||= (!tabs && suggestions.length === 0 && effortOptions.length === 0 && !fastMode && !modelError)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  const selected = modelSuggestionFor(suggestions, value)
  // `none` leaves the model at its own default unless it is one of its levels.
  const unset = effort === 'none' && !selected?.reasoning?.efforts?.includes('none')
  const effortValue = (unset ? '' : effort) || selected?.reasoning?.default_effort || ''
  const label = value ? modelSuggestionLabel(suggestions, value) : activeAgentLabel || 'Model'
  const automatic = !modelOnly && selected?.reasoning?.automatic && effortOptions.length === 0
  const effortLabel = automatic
    ? 'Thinking'
    : effortOptions.length ? reasoningEffortLabel(effortValue, effortOptions) : ''
  const effortClass = effortValue === 'ultra' || effortValue === 'ultracode' ? 'jaz-gradient' : ''
  const fast = fastMode?.checked === true
  const triggerLabel = `Model: ${label}${effortLabel ? `, reasoning effort: ${effortLabel}` : ''}${activeAgentLabel ? `, agent: ${activeAgentLabel}` : ''}${fast ? ', Fast Mode' : ''}`
  const triggerRef = usePickerTrigger(open, triggerLabel)
  const agentDirection = useDirection(agent ? agent.options.indexOf(agent.value) : 0)
  const effortDirection = useDirection(effortOptions.findIndex((option) => option.value === effortValue))
  const swipeAgent = useAgentSwipe(disabled ? undefined : tabs)
  const adjustable = effortOptions.length > 1
  const listed = Boolean(tabs || suggestions.length || loading)
  const focusSelection = useCallback((dialog: HTMLElement | null) => {
    const model = dialog?.querySelector<HTMLElement>('[role="menuitemradio"][tabindex="0"]:enabled')
    const target = dialog?.querySelector<HTMLElement>('input[type="search"]') ?? model ?? dialog?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]')
    target?.focus()
  }, [])

  return (
    <MotionConfig reducedMotion="user">
      <Popover
        open={open && !disabled}
        onClose={() => {
          setOpen(false)
          triggerRef.current?.focus()
        }}
        placement={placement}
        align={align ?? 'end'}
        gap={24}
        trigger={
          <Button
            ref={triggerRef}
            variant="secondary"
            size="sm"
            className="model-picker relative overflow-hidden focus-visible:bg-surface-2"
            style={{ justifyContent: 'flex-start' }}
            aria-haspopup="dialog"
            aria-expanded={open && !disabled}
            aria-label={triggerLabel}
            title={[label, effortLabel].filter(Boolean).join(' ') + (fast ? ' · Fast Mode' : '')}
            disabled={disabled}
            onClick={() => setOpen(!open)}
          >
            {activeAgentLogo && hasAgentLogo(activeAgentLogo) ? <Pop id={activeAgentLogo}><AgentLogo agent={activeAgentLogo} size={14} /></Pop> : null}
            <Roll value={label} direction={agentDirection} className="max-w-44" />
            {effortLabel ? <Roll value={effortLabel} direction={effortDirection} className={effortClass || 'text-ink-3'} /> : null}
            {fast ? <Zap size={12} fill="currentColor" className="shrink-0 text-primary" /> : null}
            <ChevronDown size={13} className={`shrink-0 transition-transform duration-200 ${open && !disabled ? 'rotate-180' : ''}`} />
          </Button>
        }
      >
        <div
          ref={focusSelection}
          role="dialog"
          aria-label={modelOnly ? 'Model' : 'Model and effort'}
          onWheel={swipeAgent}
          className="model-picker max-w-[calc(100vw-32px)]"
          style={{ width: Math.max(suggestions.some((model) => model.group) ? 304 : 256, tabs ? agentTabsWidth(tabs.options.length) : 0) }}
        >
          {tabs ? <AgentTabs {...tabs} disabled={disabled} /> : null}
          {listed ? (
            <ModelList
              key={agent?.value}
              models={suggestions}
              selected={selected}
              loading={loading}
              disabled={disabled}
              onPick={(model) => onChange({
                model: model.value,
                effort: model.reasoning && !model.reasoning.efforts?.includes(effortValue) ? model.reasoning.default_effort ?? '' : effortValue,
              })}
            />
          ) : null}
          <div className={`${listed ? 'mt-2 pt-1' : ''} ${tabs ? 'box-content h-16' : 'empty:hidden'}`}>
            {modelError && !loading ? (
              <p role="status" className="max-h-full overflow-y-auto px-2.5 py-2 text-[12px] leading-relaxed wrap-anywhere text-ink-2">
                {modelError}
              </p>
            ) : !modelOnly && (selected || adjustable || fastMode) ? (
              <div className="px-1 pt-1">
                <div className="flex h-6 items-center px-1.5 text-[12px] font-medium">
                  <Roll value={effortLabel || 'No effort levels'} direction={effortDirection} className={effortClass || (effortLabel ? 'text-ink' : 'font-normal text-ink-3')} />
                  {fastMode ? (
                    <button
                      type="button"
                      role="switch"
                      aria-label="Fast Mode"
                      aria-checked={fast}
                      disabled={fastMode.disabled}
                      onClick={() => fastMode.onChange(!fast)}
                      className={`ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-full pr-1 pl-2 transition-colors enabled:hover:bg-surface-2 enabled:hover:text-ink focus-visible:bg-surface-2 disabled:opacity-50 ${fast ? 'text-ink' : 'text-ink-3'}`}
                    >
                      <Zap size={12} />
                      Fast
                      <SwitchTrack checked={fast} compact />
                    </button>
                  ) : null}
                </div>
                {adjustable ? (
                  <ReasoningEffortSlider
                    compact
                    options={effortOptions}
                    value={effortValue}
                    disabled={disabled}
                    onChange={(effort) => onChange({ model: value, effort })}
                  />
                ) : (
                  <div className="flex h-9 items-center">
                    <div className="h-6 w-full rounded-[10px] bg-ink/5" />
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </Popover>
    </MotionConfig>
  )
}
