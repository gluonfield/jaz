import { memo, use, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { MCPEntrypoint, SessionEvent } from '@/lib/api/types'
import { transcriptMessageKey, type TranscriptMessage } from '@/lib/outbox'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { Collapse } from '@/components/ui/Collapse'
import { DisclosureTrigger } from '@/components/ui/DisclosureTrigger'
import { taskSurfaceFromEvent } from '@/lib/taskSurface'
import {
  buildTimeline,
  classifyTurnItems,
  isCollapsibleWork,
  stableEventKey,
  type TimelineItem,
} from './timeline'
import { useHistoryWindow } from '@/components/session/useHistoryWindow'
import { useEasedHeight } from '@/lib/hooks/useEasedHeight'
import { LiveThreadContext } from '@/lib/liveThread'
import type { HistoryPaging } from '@/lib/hooks/useSessionHistory'
import { SpokenReply } from '@/components/session/SpokenReply'
import { ActivityBlock } from './ActivityBlock'
import { AppDeliverableCard } from './AppDeliverableCard'
import type { AssistantActions } from './AssistantMarkdown'
import { Bubble } from './Bubble'
import { LiveEvent } from './LiveEvent'
import type { SessionErrorAction } from './SessionErrorNotice'

const INITIAL_VISIBLE_TURNS = 14
const VISIBLE_TURN_BATCH = 24
const INITIAL_VISIBLE_ITEMS = 90
const VISIBLE_ITEM_BATCH = 120
const NO_ENTRYPOINTS: MCPEntrypoint[] = []

type RenderOptions = {
  stacked?: boolean
  assistantActions?: AssistantActions
  activityActive?: boolean
  revealTools?: ReadonlySet<string>
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours) return `${hours}h ${minutes}m`
  if (minutes) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

function WorkSection({
  items,
  durationMs,
  defaultOpen,
  findActive = false,
  render,
}: {
  items: TimelineItem[]
  durationMs: number
  defaultOpen: boolean
  findActive?: boolean
  render: (item: TimelineItem) => ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  const effectiveOpen = open || findActive

  return (
    <div className="flex flex-col">
      <DisclosureTrigger
        label={`Worked for ${formatDuration(durationMs)}`}
        open={effectiveOpen}
        onClick={() => setOpen((value) => !value)}
        className="self-start font-medium tabular-nums"
      />
      <Collapse open={effectiveOpen} className="w-full">
        <div className="flex flex-col gap-3 pt-3">{items.map((item) => render(item))}</div>
      </Collapse>
    </div>
  )
}

// Openers take their full height in the frame the composer clears. Only
// the reply grows on a spring, with 4px below it for the focus ring.
function Turn({ live, openers, children, onResize }: {
  live: boolean
  openers: ReactNode[]
  children: ReactNode[]
  onResize?: () => void
}) {
  const box = useEasedHeight(live, { standing: true, onResize })
  return (
    <div className="-mb-1">
      {openers.length ? <div className="flex flex-col gap-2">{openers}</div> : null}
      <div ref={box} className={live ? 'overflow-y-clip [align-content:safe_end]' : undefined}>
        <div className={`flex flex-col gap-4 pb-1 max-sm:gap-2 ${openers.length && children.length ? 'pt-4 max-sm:pt-2' : ''}`}>{children}</div>
      </div>
    </div>
  )
}

function itemKey(item: TimelineItem): string {
  switch (item.kind) {
    case 'message':
      return transcriptMessageKey(item.message)
    case 'activity':
    case 'app':
      return item.key
    case 'event':
      return `event-${stableEventKey(item.event, item.eventIndex)}`
  }
}

// Result cards and system rows never fold into a turn's work: they anchor to
// the end of the turn, which also lands a row that precedes the next turn
// directly above it.
const RESULT_EVENTS = new Set(['loop_created', 'bot_activity'])

function isResultCard(item: TimelineItem): boolean {
  return item.kind === 'event' && RESULT_EVENTS.has(item.event.type)
}

function trailingErrorEventIndex(chronological: TimelineItem[], anchored: TimelineItem[]): number | undefined {
  const lastItem = (anchored.length ? anchored : chronological).at(-1)
  return lastItem?.kind === 'event' && lastItem.event.acp?.error ? lastItem.eventIndex : undefined
}

export const Transcript = memo(function Transcript({
  messages,
  events,
  scrollRef,
  sessionId,
  attachmentSessionId = sessionId,
  groupTurns = false,
  working = false,
  onResize,
  onMessage,
  findActive = false,
  revealAll = false,
  tail,
  errorAction,
  onApprovePlan,
  onArtifactPrompt,
  paging,
}: {
  messages: TranscriptMessage[]
  events: SessionEvent[]
  scrollRef: RefObject<HTMLDivElement | null>
  sessionId?: string
  attachmentSessionId?: string
  groupTurns?: boolean
  working?: boolean
  // The latest turn has resized, in time to move the scroller in the same frame.
  onResize?: () => void
  onMessage?: (node: HTMLElement | null, message: TranscriptMessage) => void
  findActive?: boolean
  // A jump target may lie outside the rendered window: drop the window so it exists.
  revealAll?: boolean
  // in-flight live exchange, rendered between history and anchored live state
  tail?: ReactNode
  errorAction?: SessionErrorAction
  onApprovePlan?: () => void
  onArtifactPrompt?: (text: string) => void
  paging?: HistoryPaging
}) {
  const entrypoints = useQuery(mcpEntrypointsQuery).data ?? NO_ENTRYPOINTS
  const {
    chronological,
    anchored,
    turns,
    permissionResolutions,
    latestTaskSurfaceEvent,
    pendingPermissionIds,
    toolSequences,
    latestSequence,
  } = useMemo(
    () => buildTimeline(messages, events, sessionId, groupTurns, entrypoints),
    [messages, events, sessionId, groupTurns, entrypoints],
  )
  const live = use(LiveThreadContext)
  // A running signal can precede the next prompt. Leave the previous
  // turn folded until its transcript actually changes.
  const lastItem = chronological.at(-1)
  const lastKey = lastItem && itemKey(lastItem)
  const settledKey = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (!working) settledKey.current = lastKey
  }, [working, lastKey])
  const previousActivity = useRef({ sessionId, latestSequence, toolSequences })
  const previous = previousActivity.current
  let revealTools: Set<string> | undefined
  if (working && live && !findActive && previous.sessionId === sessionId && latestSequence > previous.latestSequence) {
    for (const [key, sequence] of toolSequences) {
      if (sequence > previous.latestSequence && !previous.toolSequences.has(key)) {
        (revealTools ??= new Set()).add(key)
      }
    }
  }
  useLayoutEffect(() => {
    const observed = previousActivity.current
    previousActivity.current = {
      sessionId,
      latestSequence: observed.sessionId === sessionId ? Math.max(observed.latestSequence, latestSequence) : latestSequence,
      toolSequences,
    }
  }, [sessionId, latestSequence, toolSequences])
  const firstItemAt = (index: number) =>
    groupTurns ? turns[index]?.openers[0] ?? turns[index]?.items[0] : chronological[index]
  const { start: historyStart, historyRef } = useHistoryWindow({
    scrollRef,
    count: groupTurns ? turns.length : chronological.length,
    initial: groupTurns ? INITIAL_VISIBLE_TURNS : INITIAL_VISIBLE_ITEMS,
    batch: groupTurns ? VISIBLE_TURN_BATCH : VISIBLE_ITEM_BATCH,
    keyAt: (index) => {
      const item = firstItemAt(index)
      return item && itemKey(item)
    },
    paging,
    // A find or a jump target must be able to land anywhere in the history.
    showAll: findActive || revealAll,
  })
  const visibleChronological = chronological.slice(historyStart)
  const visibleTurns = turns.slice(historyStart)
  const errorActionEventIndex = errorAction ? trailingErrorEventIndex(chronological, anchored) : undefined

  const renderItem = (item: TimelineItem, options: RenderOptions = {}): ReactNode => {
    const { assistantActions } = options
    switch (item.kind) {
      case 'message':
        return (
          <div
            key={itemKey(item)}
            ref={(node) => onMessage?.(node, item.message)}
            data-message-seq={item.message.seq}
            className={`scroll-mt-24 ${groupTurns ? '' : 'my-1.5'}`}
          >
            <Bubble
              message={item.message}
              stacked={options.stacked}
              assistantActions={assistantActions}
              onArtifactPrompt={onArtifactPrompt}
              attachmentSessionId={attachmentSessionId}
            />
          </div>
        )
      case 'activity':
        return (
          <ActivityBlock
            key={itemKey(item)}
            entries={item.entries}
            header={item.header}
            active={options.activityActive}
            findActive={findActive}
            revealTools={options.revealTools}
          />
        )
      case 'app':
        return <AppDeliverableCard key={itemKey(item)} result={item.result} />
      case 'event': {
        if (item.collapseVoice && item.event.voice) {
          return <SpokenReply key={itemKey(item)} voice={item.event.voice} findActive={findActive} assistantActions={assistantActions} />
        }
        const taskSurface = taskSurfaceFromEvent(item.event)
        return (
          <LiveEvent
            key={itemKey(item)}
            event={item.event}
            showHeader={item.showHeader}
            working={working}
            findActive={findActive}
            showTaskSurface={
              Boolean(
                taskSurface &&
                  (!item.event.acp ||
                    latestTaskSurfaceEvent.get(item.event.acp.id) === item.eventIndex),
              )
            }
            onApprovePlan={onApprovePlan}
            onArtifactPrompt={onArtifactPrompt}
            errorAction={item.eventIndex === errorActionEventIndex ? errorAction : undefined}
            assistantActions={assistantActions}
            permissionResolution={
              item.event.permission ? permissionResolutions.get(item.event.permission.id) : undefined
            }
          />
        )
      }
    }
  }

  if (!groupTurns) {
    return (
      <div ref={historyRef} className="relative flex flex-col [overflow-anchor:none] gap-2" aria-busy={paging?.loading}>
        {visibleChronological.map((item, index) =>
          renderItem(item, {
            activityActive: working && index === visibleChronological.length - 1,
            revealTools,
          }),
        )}
        {tail}
        {anchored.map((item) => renderItem(item))}
      </div>
    )
  }

  return (
    // Turns are spaced wider than the sections inside one turn; at the same gap
    // there is nothing marking where a turn ends and the next begins.
    <div ref={historyRef} className="@container relative flex flex-col [overflow-anchor:none] gap-5 max-sm:gap-3.5" aria-busy={paging?.loading}>
      {visibleTurns.map((turn, visibleTurnIndex) => {
        const last = visibleTurnIndex === visibleTurns.length - 1
        const active = working && last && lastKey !== settledKey.current
        const resultCards = turn.items.filter(isResultCard)
        const flow = turn.items.filter((item) => !isResultCard(item))
        const sections: ReactNode[] = []
        if (active) {
          flow.forEach((item, index) => {
            const trailing = index === flow.length - 1
            const work = isCollapsibleWork(item, pendingPermissionIds, latestTaskSurfaceEvent)
            sections.push(renderItem(item, { activityActive: trailing, assistantActions: work ? 'hidden' : 'pending', revealTools }))
          })
        } else {
          // One "Worked for" disclosure per turn holds all folded work, so a shown
          // message can't split the turn into a staircase of tiny disclosures.
          const { workItems, resultItems } = classifyTurnItems(
            flow,
            pendingPermissionIds,
            latestTaskSurfaceEvent,
          )
          if (workItems.length) {
            const durationMs =
              Math.max(...workItems.map((item) => item.at)) - (turn.openers.at(-1)?.at ?? workItems[0].at)
            sections.push(
              <WorkSection
                key="work"
                items={workItems}
                durationMs={durationMs}
                defaultOpen={false}
                findActive={findActive}
                render={(item) => renderItem(item, { assistantActions: 'hidden' })}
              />,
            )
          }
          resultItems.forEach((item) => sections.push(renderItem(item)))
        }
        resultCards.forEach((item) => sections.push(renderItem(item)))
        return (
          <Turn
            key={itemKey(turn.openers[0] ?? turn.items[0])}
            live={live && last}
            openers={turn.openers.map((item) => renderItem(item, { stacked: turn.openers.length > 1 }))}
            onResize={onResize}
          >
            {sections}
          </Turn>
        )
      })}
      {tail}
      {anchored.map((item) => renderItem(item))}
    </div>
  )
})
