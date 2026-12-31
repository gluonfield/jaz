import { useQuery, useQueryClient } from '@tanstack/react-query'
import { motion, useReducedMotion } from 'motion/react'
import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ComposerCard } from '@/components/session/Composer'
import { SelectionContextToolbar } from '@/components/session/SelectionContextToolbar'
import { SidePanelControl } from '@/components/session/SidePanelControl'
import { panelSpring, SidePanelCard } from '@/components/session/SidePanelDrawer'
import { THREAD_COLUMN_CLASS } from '@/components/session/threadLayout'
import { useThreadAutoScroll } from '@/components/session/useThreadAutoScroll'
import { useComposerContexts } from '@/components/session/useComposerContexts'
import { EmptyState } from '@/components/ui/EmptyState'
import { FileDropScope } from '@/components/ui/FileDrop'
import { useToast } from '@/components/ui/toast'
import { sendGroupMessage } from '@/lib/api/bots'
import { newThreadRequestID } from '@/lib/api/canonicalThreads'
import { isCloudApiSession } from '@/lib/api/client'
import { markThreadSeen } from '@/lib/api/feed'
import { sessionEventsQuery, uploadSessionFile } from '@/lib/api/sessions'
import type { Bot } from '@/lib/api/types'
import { botAvatars, botChat } from '@/lib/bots'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { modalDialogOpen } from '@/lib/dom/modal'
import { groupLog, type GroupPost, type GroupPosts } from '@/lib/groupPosts'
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
import { LiveThreadContext } from '@/lib/liveThread'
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
  const draftKey = `jaz.groupDraft.${group.id}`
  const contexts = useComposerContexts({ storageKey: draftKey, storage: 'local', allowReply: false })
  const session = history.data?.session
  const cloudRunId = session?.backend === 'cloud' || isCloudApiSession() ? session?.run_id || `run_${group.id}` : undefined
  const uploadAttachment = (file: File) => uploadSessionFile(group.id, file, { cloudRunId })
  const stream = useQuery(sessionEventsQuery(group.id))
  const { live } = useSessionEvents(group.id, history.data)
  const { scrollRef, attachScroll, onScroll, scrollToBottom, onArrival } = useThreadAutoScroll({ resetKey: group.id })
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [posts, setPosts] = useState<GroupPosts>(() => ({ pending: [], saved: new Map() }))
  const events = useMemo(
    () => coalesceSessionEvents([...(history.data?.events ?? []), ...stream.data]),
    [history.data?.events, stream.data],
  )
  const room = useMemo(() => botChat([], events, { id: group.id, name: group.name }, []).entries, [events, group.id, group.name])
  const log = useMemo(() => groupLog(room, posts), [room, posts])
  if (log.posts !== posts) setPosts(log.posts)
  const entries = log.entries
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
    scrollToBottom()
    setSending(true)
    const key = newThreadRequestID()
    const after = events.reduce((cursor, event) => Math.max(cursor, event.seq ?? 0), history.paging.through ?? 0)
    const at = new Date().toISOString()
    try {
      const uploaded = await Promise.all((options.files ?? []).map(uploadAttachment))
      const prepared = preparedSendMessage(options, uploaded)
      const post: GroupPost = {
        after,
        entry: {
          kind: 'user', key, at, text, contexts: options.contexts, attachments: prepared.attachments,
          attachmentSessionId: group.id, delivery: { id: key, state: 'sending' },
        },
      }
      setPosts((current) => ({ ...current, pending: [...current.pending, post] }))
      await sendGroupMessage(group.id, text, prepared)
      void history.refetch()
    } catch (error) {
      setPosts((current) => ({ ...current, pending: current.pending.filter((post) => post.entry.key !== key) }))
      toast(`Couldn't send: ${(error as Error).message}`, 'danger')
      throw error
    } finally {
      setSending(false)
    }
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
    <FileDropScope className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div ref={attachScroll} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
          <div className={`${THREAD_COLUMN_CLASS} flex min-h-full flex-col justify-end py-6`}>
            {history.isError && !history.data ? (
              <EmptyState title="Couldn't load this chat" />
            ) : history.data ? (
              <MCPAppThreadContext value={{ id: group.id, send: (text) => void send(text) }}>
                {!entries.length ? <EmptyState title="Say something to the group" /> : null}
                <LiveThreadContext value={live}>
                  <ChatLog
                    entries={entries}
                    bots={bots}
                    mentionBots={members}
                    named
                    working={working.map((bot) => ({ bot }))}
                    scrollRef={scrollRef}
                    onArrival={onArrival}
                    paging={history.paging}
                  />
                </LiveThreadContext>
              </MCPAppThreadContext>
            ) : null}
          </div>
        </div>
        {isViewer || sending ? null : <SelectionContextToolbar scrollRef={scrollRef} onAdd={contexts.addSelection} />}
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
              disabled={sending || !history.data}
              draftStorageKey={draftKey}
              draftStorage="local"
              attachmentSessionId={group.id}
              onSend={send}
              contexts={contexts.contexts}
              onRemoveContext={contexts.removeContext}
              onReplaceContexts={contexts.replaceContexts}
              onUploadAttachment={uploadAttachment}
            />
          )}
        </div>
      </div>
      {isMobile ? details : slot && createPortal(details, slot)}
    </FileDropScope>
  )
}
