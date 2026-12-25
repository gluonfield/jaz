import type { DisplayToolCall } from './toolPresentation'
import type { ReactNode } from 'react'
import { AppDeliverableCard } from './AppDeliverableCard'
import { appDeliverable } from '@/lib/appTool'
import { ArtifactBlock } from './ArtifactBlock'
import { ToolDisclosure } from './ToolDisclosure'
import { isWidgetToolName } from '@/lib/toolVisibility'

interface ToolCallItem {
  key: string
  name: string
  args?: string
  result?: string
  pending?: boolean
}

function inputValue(raw?: string): unknown {
  if (!raw) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

export function ToolCalls({
  calls,
  live = false,
  onArtifactPrompt,
}: {
  calls: ToolCallItem[]
  live?: boolean
  onArtifactPrompt?: (text: string) => void
}) {
  const rows: ReactNode[] = []
  let run: DisplayToolCall[] = []
  const flush = () => {
    if (!run.length) return
    const active = run.some((call) => call.status === 'running')
    rows.push(<ToolDisclosure key={`run-${run[0].id}`} calls={run} active={active} reveal={live} />)
    run = []
  }

  for (const call of calls) {
    const acpCall: DisplayToolCall = {
      id: call.key,
      tool_name: call.name,
      status: call.pending ? 'running' : 'completed',
      raw_input: inputValue(call.args),
      raw_output: call.result,
    }
    const result = appDeliverable(acpCall)
    if (result) {
      flush()
      rows.push(<AppDeliverableCard key={call.key} result={result} />)
      continue
    }
    if (!isWidgetToolName(call.name)) {
      run.push(acpCall)
      continue
    }
    flush()
    rows.push(
      <ArtifactBlock
        key={call.key}
        args={call.args}
        result={call.result}
        pending={call.pending}
        onSendPrompt={onArtifactPrompt}
      />,
    )
  }
  flush()

  return <>{rows}</>
}
