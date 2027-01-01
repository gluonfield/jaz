import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { ModelSelect } from '@/components/session/ModelSelect'
import { Checkbox } from '@/components/ui/Checkbox'
import { Popover } from '@/components/ui/Popover'
import { Select } from '@/components/ui/Select'
import { agentLabel } from '@/lib/agentLabel'
import { pluginsQuery } from '@/lib/api/plugins'
import type { AgentSessionState, Bot } from '@/lib/api/types'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { useAgentModelCatalog } from '@/lib/hooks/useAgentModelCatalog'
import { type ModelSelection, pickerEffortOptions, unavailableModelMessage } from '@/lib/modelPicker'
import { useUpdateBot } from './useUpdateBot'

// The bot's agent, model, and plugin allowlist. A running agent's own options
// are the truth for the bot; before it starts, the bot's stored pick is, and
// then the agent's default. A model or effort pick shows at once and keeps the
// picker open while it saves; it holds until the bot's queued saves finish and
// the bot reports a new value, or the last save fails.
export function BotAgentSettings({ bot, agentSession, working }: { bot: Bot; agentSession?: AgentSessionState; working: boolean }) {
  const isViewer = useIsCloudViewer()
  const installedPlugins = (useQuery(pluginsQuery).data ?? []).filter((plugin) => plugin.installed && plugin.enabled)
  const update = useUpdateBot(bot.id)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [picked, setPicked] = useState<{ selection: ModelSelection; over: string } | null>(null)
  const locked = working || isViewer
  const disabled = locked || update.isPending
  const agent = bot.agent ?? ''
  const liveModel = agentSession?.config_options?.find((option) => option.category === 'model')?.current_value
  const liveEffort = agentSession?.config_options?.find((option) => option.category === 'thought_level')?.current_value
  const reported = { model: liveModel || bot.model, effort: liveEffort || bot.reasoning_effort }
  const seen = `${reported.model}/${reported.effort}`
  if (picked && !update.isPending && (update.isError || picked.over !== seen)) {
    setPicked(null)
  }
  const shown = picked?.selection ?? reported
  const catalog = useAgentModelCatalog({ agent, model: shown.model, effort: shown.effort })
  const selectValue = catalog.agent
  const selectOptions = catalog.agentOptions
  const unavailable = !catalog.usingCloud && unavailableModelMessage(agent, catalog.model, catalog.modelSuggestions, catalog.modelsError)
  const effortOptions = pickerEffortOptions(catalog.effortOptions)
  const effort = unavailable ? shown.effort || catalog.effort : catalog.effort
  const inheritsAll = bot.plugins === undefined
  const selectedPlugins = new Set(bot.plugins ?? [])
  const pluginsLabel = inheritsAll
    ? 'All enabled'
    : selectedPlugins.size === 0
      ? 'None'
      : `${selectedPlugins.size} selected`

  const pickModel = (selection: ModelSelection) => {
    setPicked({ selection, over: seen })
    update.mutate({ model: selection.model, reasoning_effort: selection.effort })
  }

  const togglePlugin = (pluginID: string, checked: boolean) => {
    const next = new Set(inheritsAll ? installedPlugins.map((plugin) => plugin.id) : selectedPlugins)
    if (checked) next.add(pluginID)
    else next.delete(pluginID)
    update.mutate({ plugins: Array.from(next).sort() })
  }

  return (
    <div className="divide-y divide-ink/7 rounded-xl bg-ink/5 px-3.5">
      <Row label="Agent">
        <Select
          aria-label="Agent"
          variant="plain"
          className="h-10"
          value={selectValue}
          fallbackLabel={agentLabel(agent)}
          options={selectOptions}
          disabled={disabled || selectOptions.length === 0}
          onChange={(next) => {
            if (next === selectValue) return
            const picked = catalog.pickAgent(next)
            if (!window.confirm(`Move ${bot.name} to ${picked.label}? ${picked.label} starts with a fresh memory; the chat and routines stay.`)) return
            update.mutate(picked.botPatch)
          }}
        />
      </Row>
      <Row label="Model">
        <div className="-mr-2.5 flex min-w-0 flex-1 justify-end [&>div]:min-w-0 [&_button]:max-w-full [&_button>span:first-child]:shrink">
          <ModelSelect
            key={selectValue}
            value={catalog.model}
            effort={effort}
            suggestions={catalog.modelSuggestions}
            effortOptions={[]}
            modelOnly
            loading={catalog.loading}
            disabled={locked}
            placement="below"
            align="end"
            onChange={pickModel}
          />
        </div>
      </Row>
      {unavailable ? (
        <p role="status" className="py-2 text-[12px] leading-relaxed text-danger">
          {unavailable}
        </p>
      ) : null}
      <Row label="Effort">
        {effortOptions.length ? (
          <Select
            aria-label="Effort"
            variant="plain"
            className="h-10"
            value={effort}
            options={effortOptions}
            disabled={disabled || !!unavailable || effortOptions.length < 2}
            onChange={(next) => pickModel({ model: catalog.model, effort: next })}
          />
        ) : <span className="ml-auto text-[13px] text-ink-3">{effort || 'Default'}</span>}
      </Row>
      <Row label="Plugins">
        <div className="flex min-w-0 flex-1 justify-end">
          <Popover
            open={pluginsOpen}
            onClose={() => setPluginsOpen(false)}
            placement="below"
            align="end"
            trigger={
              <button
                type="button"
                disabled={disabled}
                onClick={() => setPluginsOpen((value) => !value)}
                className="inline-flex h-10 cursor-pointer items-center gap-2 text-[13px] text-ink-2 transition-colors hover:text-ink disabled:cursor-default disabled:opacity-50"
              >
                <span>{pluginsLabel}</span>
                <ChevronDown size={13} aria-hidden />
              </button>
            }
          >
            <div className="w-60 space-y-1 p-2">
              <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px] font-medium text-ink hover:bg-list-hover">
                <Checkbox
                  checked={inheritsAll}
                  onChange={(checked) => {
                    if (checked) {
                      update.mutate({ inherit_plugins: true })
                    } else {
                      update.mutate({ plugins: installedPlugins.map((plugin) => plugin.id) })
                    }
                  }}
                />
                <span>All enabled plugins</span>
              </label>
              {installedPlugins.length > 0 ? (
                <div className="max-h-56 space-y-0.5 overflow-y-auto border-t border-border/60 pt-1">
                  {installedPlugins.map((plugin) => {
                    const checked = inheritsAll || selectedPlugins.has(plugin.id)
                    return (
                      <label
                        key={plugin.id}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px] text-ink-2 hover:bg-list-hover hover:text-ink"
                      >
                        <Checkbox
                          checked={checked}
                          onChange={(next) => togglePlugin(plugin.id, next)}
                        />
                        <span className="truncate">{plugin.display_name}</span>
                      </label>
                    )
                  })}
                </div>
              ) : null}
            </div>
          </Popover>
        </div>
      </Row>
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex h-[46px] items-center gap-2 tracking-[-0.01em]">
      <span className="shrink-0 text-[14px] text-ink">{label}</span>
      {children}
    </div>
  )
}
