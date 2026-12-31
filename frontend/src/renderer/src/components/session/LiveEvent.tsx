import { memo } from 'react'
import type { ACPPermission, SessionEvent } from '@/lib/api/types'
import { isParentChildACPEvent } from '@/lib/sessionEvents'
import { taskSurfaceFromEvent } from '@/lib/taskSurface'
import { ThinkingBlock } from '@/components/session/ThinkingBlock'
import { Bubble } from '@/components/session/Bubble'
import { ACPEventHeader } from './ACPEventHeader'
import { PresentedContent } from './PresentedContent'
import { AssistantMarkdown, type AssistantActions } from './AssistantMarkdown'
import { MarkdownImage } from './MarkdownImage'
import { markdownImageSource } from '@/lib/markdownImages'
import { MCPAppResult } from '@/components/apps/MCPAppResult'
import { SessionErrorNotice, type SessionErrorAction } from './SessionErrorNotice'
import { SystemEventRow } from './SystemEventRow'
import { TaskChecklist } from './TaskChecklist'
import { ToolDisclosure } from './ToolDisclosure'
import { PermissionCard } from './TranscriptPermissions'

export const LiveEvent = memo(function LiveEvent({
  event,
  showHeader,
  working = false,
  findActive = false,
  assistantActions,
  permissionResolution,
  showTaskSurface,
  onApprovePlan,
  onArtifactPrompt,
  errorAction,
}: {
  event: SessionEvent
  showHeader: boolean
  working?: boolean
  findActive?: boolean
  assistantActions?: AssistantActions
  permissionResolution?: ACPPermission
  showTaskSurface?: boolean
  onApprovePlan?: () => void
  onArtifactPrompt?: (text: string) => void
  errorAction?: SessionErrorAction
}) {
  if (event.type === 'bot_activity' || event.type === 'loop_created') {
    return <SystemEventRow event={event} />
  }
  if (event.voice) {
    return <Bubble message={{ seq: event.seq ?? 0, role: event.voice.role, content: event.voice.text, blocks: [], created_at: event.voice.at }} assistantActions={assistantActions} />
  }
  const eventTaskSurface = taskSurfaceFromEvent(event)
  const taskSurface = showTaskSurface ? eventTaskSurface : undefined
  const parentChild = isParentChildACPEvent(event)
  const toolCalls = parentChild ? undefined : event.acp?.tool_calls
  const artifact = event.type === 'artifact' ? event.artifact : undefined
  const mcpApp = event.type === 'mcp_app' ? event.mcp_app : undefined
  return (
    <div className="flex min-w-0 max-w-[var(--prose-max)] flex-col gap-2">
      {showHeader && event.acp ? (
        <ACPEventHeader agent={event.acp.agent} title={event.acp.title} at={event.at} />
      ) : null}
      {event.acp?.thought ? <ThinkingBlock text={event.acp.thought} findActive={findActive} /> : null}
      {artifact ? <PresentedContent presentation={artifact} onSendPrompt={onArtifactPrompt} /> : null}
      {mcpApp ? <MCPAppResult app={mcpApp} /> : null}
      {event.content && !artifact ? (
        <AssistantMarkdown text={event.content} createdAt={event.at} assistantActions={assistantActions} />
      ) : null}
      {event.acp?.images?.map((image, index) => {
        const source = image.base64 ? `data:${image.media_type || 'image/png'};base64,${image.base64}` : image.url ?? ''
        const resolved = markdownImageSource(source)
        return <MarkdownImage key={index} identity={`${event.session_id}:${event.first_seq ?? event.seq}:${index}`} alt="Assistant image" src={resolved && 'url' in resolved ? resolved.url : undefined} />
      })}
      {event.acp?.error ? <SessionErrorNotice message={event.acp.error} action={errorAction} /> : null}
      {toolCalls?.length ? <ToolDisclosure calls={toolCalls} active={working} /> : null}
      {event.permission ? (
        <PermissionCard event={event} resolution={permissionResolution} />
      ) : null}
      {taskSurface ? (
        <TaskChecklist surface={taskSurface} active={working} onApprovePlan={onApprovePlan} />
      ) : null}
    </div>
  )
})
