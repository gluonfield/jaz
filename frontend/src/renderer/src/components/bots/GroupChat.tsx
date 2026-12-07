import { useQuery, useQueryClient } from '@tanstack/react-query'
import { motion, useReducedMotion } from 'motion/react'
import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ComposerCard } from '@/components/session/Composer'
import { SidePanelControl } from '@/components/session/SidePanelControl'
import { panelSpring, SidePanelCard } from '@/components/session/SidePanelDrawer'
import { THREAD_COLUMN_CLASS } from '@/components/session/threadLayout'
import { useThreadAutoScroll } from '@/components/session/useThreadAutoScroll'
import { EmptyState } from '@/components/ui/EmptyState'
import { FileDropScope } from '@/components/ui/FileDrop'
import { useToast } from '@/components/ui/toast'
import { sendGroupMessage } from '@/lib/api/bots'
import { markThreadSeen } from '@/lib/api/feed'
import { sessionEventsQuery, uploadSessionAttachment } from '@/lib/api/sessions'
import type { Bot } from '@/lib/api/types'
import { botAvatars, botChat } from '@/lib/bots'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { modalDialogOpen } from '@/lib/dom/modal'
import { useSessionEvents } from '@/lib/hooks/useSessionEvents'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { useSessionHistory } from '@/lib/hooks/useSessionHistory'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { MCPAppThreadContext } from '@/lib/mcpAppThread'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { preparedSendMessage, type SendMessageOptions } from '@/lib/sendMessage'
import { coalesceSessionEvents } from '@/lib/sessionEvents'
import { SidePanelSlot } from '@/lib/sidePanelSlot'
import { OVERVIEW_PANEL_WIDTH } from '@/lib/sidePanelTabs'
import { useTitlebarActions, useTitlebarSlot } from '@/lib/titlebar'
import { BotPill } from './BotAvatar'
import { ChatLog } from './ChatLog'
import { GroupDetails } from './GroupDetails'

// A group is a room, not an agent thread: its transcript is the room_message
// events on the group's thread, and messages go to the room, which decides
// which members answer.
export function GroupChat({ group, bots }: { group: Bot; bots: Bot[] }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const isViewer = useIsCloudViewer()
  const reportHistoryError = useCallback(
    (message: string) => toast(`Couldn't load earlier history: ${message}`, 'danger'),
    [toast],
  )
  const history = useSessionHistory(group.id, reportHistoryError)
  const live = useQuery(sessionEventsQuery(group.id))
  useSessionEvents(group.id, history.data)
  const { scrollRef, attachScroll, onScroll, pinToBottom } = useThreadAutoScroll({ resetKey: group.id })
  const [detailsOpen, setDetailsOpen] = useState(false)
  const entries = useMemo(
    () => botChat([], coalesceSessionEvents([...(history.data?.events ?? []), ...live.data]), group, []).entries,
    [history.data?.events, live.data, group],
  )
  const members = useMemo(() => bots.filter((bot) => group.members?.includes(bot.id)), [bots, group.members])
  const working = members.filter((bot) => group.working?.includes(bot.id))
  const reducedMotion = useReducedMotion()
  const isMobile = useIsMobile()
  const { slot } = useContext(SidePanelSlot)

  useEffect(() => {
    void markThreadSeen(group.id).finally(() => invalidateSessionLists(queryClient))
  }, [group.id, queryClient])
  const toggleDetails = useCallback(() => setDetailsOpen((open) => !open), [])
  useTitlebarSlot(useMemo(() => <BotPill avatars={botAvatars(group, bots)} name={group.name} open={detailsOpen} onToggle={toggleDetails} />, [group, bots, detailsOpen, toggleDetails]))
  useTitlebarActions(
    useMemo(
      () => (
        <SidePanelControl
          open={detailsOpen}
          mode="overview"
          modes={['overview']}
          overviewLabel="Details"
          onToggle={toggleDetails}
        />
      ),
      [detailsOpen, toggleDetails],
    ),
  )
  useWindowEvent('keydown', (e) => {
    if (e.defaultPrevented || !e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || modalDialogOpen()) return
    if (e.key.toLowerCase() !== 'o') return
    e.preventDefault()
    toggleDetails()
  })
  const send = async (text: string, options: SendMessageOptions = {}) => {
    if (isViewer) return
    try {
      const uploaded = await Promise.all((options.files ?? []).map((file) => uploadSessionAttachment(group.id, file)))
      await sendGroupMessage(group.id, text, preparedSendMessage(options, uploaded).attachmentIds)
    } catch (error) {
      toast(`Couldn't send: ${(error as Error).message}`, 'danger')
      throw error
    }
    pinToBottom()
  }

  const details = (
    <motion.div
      initial={false}
      animate={{ width: detailsOpen ? OVERVIEW_PANEL_WIDTH : 0 }}
      transition={reducedMotion ? { duration: 0 } : { type: 'spring', ...panelSpring }}
      inert={!detailsOpen}
      className="h-full shrink-0 max-sm:absolute max-sm:inset-y-0 max-sm:right-0 max-sm:z-shell max-sm:overflow-hidden"
    >
      <SidePanelCard open={detailsOpen}>
        <GroupDetails group={group} bots={bots} />
      </SidePanelCard>
    </motion.div>
  )

  return (
    <FileDropScope className="relative flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div ref={attachScroll} onScroll={onScroll} className="scrollbar-quiet min-h-0 flex-1 overflow-y-auto">
          <div className={`${THREAD_COLUMN_CLASS} py-6`}>
            {history.isError && !history.data ? (
              <EmptyState title="Couldn't load this chat" />
            ) : history.data && !entries.length ? (
              <EmptyState title="Say something to the group" />
            ) : (
              <MCPAppThreadContext value={{ id: group.id, send: (text) => void send(text) }}>
                <ChatLog
                  entries={entries}
                  bots={bots}
                  mentionBots={members}
                  named
                  working={working.map((bot) => ({ bot }))}
                  scrollRef={scrollRef}
                  paging={history.paging}
                />
              </MCPAppThreadContext>
            )}
          </div>
        </div>
        <div className={`${THREAD_COLUMN_CLASS} w-full pb-4`}>
          {isViewer ? (
            <div className="rounded-card border border-border bg-surface px-4 py-3 text-center text-[13px] text-ink-3">
              View-only access — viewers cannot send messages in this workspace.
            </div>
          ) : (
            <ComposerCard
              streaming={false}
              placeholder={`Message ${group.name}`}
              chat
              clearTiming="immediate"
              draftStorageKey={`jaz.groupDraft.${group.id}`}
              draftStorage="local"
              attachmentSessionId={group.id}
              onSend={send}
              onUploadAttachment={(file) => uploadSessionAttachment(group.id, file)}
            />
          )}
        </div>
      </div>
      {isMobile ? details : slot && createPortal(details, slot)}
    </FileDropScope>
  )
}
