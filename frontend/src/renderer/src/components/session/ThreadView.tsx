import { useComputerControl } from '@/lib/hooks/useComputerControl'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { ArrowDown, Play } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BottomDock } from '@/components/session/BottomDock'
import { Composer, PlanDecisionCard } from '@/components/session/Composer'
import { NativeModelOptions } from '@/components/session/NativeModelOptions'
import { useSessionConfig } from '@/components/session/useSessionConfig'
import { SelectionContextToolbar } from '@/components/session/SelectionContextToolbar'
import { useComposerContexts } from '@/components/session/useComposerContexts'
import { ThreadCanvas } from '@/components/canvas/ThreadCanvas'
import { CanvasChatToggle, useCanvasChat } from '@/components/canvas/CanvasChat'
import { useAppContexts } from '@/components/apps/useAppContexts'
import { useCanvasContexts } from '@/components/canvas/useCanvasContexts'
import { FileReaderLinkProvider, PreviewLinkProvider } from '@/components/session/MessageMarkdown'
import { MarkdownArtifactContext } from '@/components/session/MarkdownArtifact'
import { MessageDeliveryActions } from '@/components/session/DeliveryStatus'
import { ArtifactPanelContext } from '@/lib/artifactPanel'
import { SessionErrorNotice, type SessionErrorAction } from '@/components/session/SessionErrorNotice'
import { SessionLivenessIndicator } from '@/components/session/SessionLivenessIndicator'
import { GoalStatusBar } from '@/components/session/GoalStatusBar'
import { CloudSpendBanner } from '@/components/session/CloudSpendBanner'
import { PendingSteerBubble } from '@/components/session/PendingSteerBubble'
import { PendingSessionHistory } from '@/components/session/PendingSessionHistory'
import { swarmQuery } from '@/lib/api/swarm'
import { SidePanel } from '@/components/session/SidePanel'
import { SidePanelLauncher } from '@/components/session/SidePanelTabs'
import { SessionTitlebar, type TitlebarHeader } from '@/components/session/SessionTitlebar'
import { SidePanelDrawer } from '@/components/session/SidePanelDrawer'
import { useSidePanelState } from '@/components/session/SidePanelState'
import { ThreadFindBar } from '@/components/session/ThreadFindBar'
import { ThreadOutline } from '@/components/session/ThreadOutline'
import { Transcript } from '@/components/session/Transcript'
import { deriveSessionView, isCodexACPSession, sessionEventErrorMessage } from '@/components/session/sessionView'
import { THREAD_COLUMN_CLASS } from '@/components/session/threadLayout'
import { useThreadJump } from '@/components/session/useThreadJump'
import { useThreadFind } from '@/components/session/useThreadFind'
import { useThreadAutoScroll } from '@/components/session/useThreadAutoScroll'
import { useLiveSessionSend } from '@/components/session/useLiveSessionSend'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { HorizontalResizeHandle } from '@/components/ui/HorizontalResizeHandle'
import { FileDropScope } from '@/components/ui/FileDrop'
import { useToast } from '@/components/ui/toast'
import { ENVIRONMENT_SETUP_SOURCE } from '@/lib/api/cloudEnvironments'
import { isCloudApiSession } from '@/lib/api/client'
import { isSpendCapError } from '@/lib/api/cloudUsage'
import { voiceAvailableQuery } from '@/lib/api/liveVoice'
import { threadPluginViewsQuery } from '@/lib/api/plugins'
import {
  answerSessionInteractiveResponse,
  cancelSession,
  clearSessionGoal,
  markSessionSeen,
  sendSessionSideChat,
  sessionCloudRunId,
  sessionEventsQuery,
  sessionOverviewQuery,
  sessionRepoQuery,
  uploadSessionFile,
} from '@/lib/api/sessions'
import type { AgentSessionState, ChatMessage, SessionEvent, SessionOverview } from '@/lib/api/types'
import { isCloudViewerRole, useCloudSession } from '@/lib/cloudSession'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { MCPAppThreadContext, type MCPAppThread } from '@/lib/mcpAppThread'
import { SidePanelSlot } from '@/lib/sidePanelSlot'
import { isPanelPresentation, type CanvasTarget } from '@/lib/sidePanelTabs'
import { useSessionEvents } from '@/lib/hooks/useSessionEvents'
import { historyAccessDenied, type HistoryPaging, useSessionHistory } from '@/lib/hooks/useSessionHistory'
import { useSessionQueue } from '@/lib/hooks/useSessionQueue'
import { useVoiceMode } from '@/lib/hooks/useVoiceMode'
import { VoiceMode } from '@/components/session/VoiceMode'
import { invalidateSessionLists, invalidateSessionTurnQueries } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import { type PlanApprovalAction } from '@/lib/taskSurface'
import { preparedSendMessage, type ReplyTarget, type SendMessageHandler, type SendMessageOptions } from '@/lib/sendMessage'
import { latestEventTimeISO } from '@/lib/sessionLiveness'
import type { ProviderSubagentView } from '@/lib/providerSubagents'
import type { SpawnedThreadView } from '@/lib/spawnedThreads'
import type { PendingUserMessage } from '@/lib/outbox'

function ScrollToBottomButton({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.button
          type="button"
          key="scroll-to-bottom"
          aria-label="Scroll to latest message"
          title="Scroll to latest message"
          onClick={onClick}
          initial={{ opacity: 0, scale: 0.85, y: 6 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.85, y: 6 }}
          whileTap={{ scale: 0.96 }}
          transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
          // It floats over live transcript content, including surfaces it shares
          // a fill with, so it needs an edge of its own to read as a control
          // rather than a hole punched in whatever is behind it.
          className="mx-auto mb-2 grid size-10 place-items-center rounded-full bg-surface text-ink shadow-[0_8px_24px_rgba(0,0,0,0.14)] ring-1 ring-border transition-colors duration-150 hover:bg-surface-2"
        >
          <ArrowDown size={17} />
        </motion.button>
      ) : null}
    </AnimatePresence>
  )
}

const SESSION_DRAFT_KEY_PREFIX = 'jaz.sessionDraft.'

const TRANSCRIPT_DOCK_GAP_PX = 20
const EMPTY_OVERVIEW: SessionOverview = { threads: [], subagents: [] }

export interface ThreadChatView {
  revealAll: boolean
  empty: boolean
  messages: ChatMessage[]
  events: SessionEvent[]
  scrollRef: RefObject<HTMLDivElement | null>
  paging: HistoryPaging
  working: boolean
  send: (text: string) => void
  showDetails: () => void
  isCloud: boolean
  isReadOnly: boolean
  startReply: (target: ReplyTarget) => void
  jumpToReply: (id: string) => void
}

export interface ThreadDetailsView {
  agentSession?: AgentSessionState
  working: boolean
  threads: SpawnedThreadView[]
  subagents: ProviderSubagentView[]
}

// One thread's full view: transcript, composer, and side panel. An owning
// surface (a bot) may replace the Overview panel with `details` and the titlebar
// identity with `header`, which toggles that panel; `openDetails` decides
// whether the panel starts open;
// `chat` replaces the agent transcript with a chat log and the composer with
// its messenger layout.
export function ThreadView({
  sessionId,
  message,
  page,
  item,
  navigationKey,
  initialPrompt,
  header,
  details,
  openDetails,
  placeholder,
  chat,
}: {
  sessionId: string
  message?: number
  page?: string
  item?: string
  navigationKey?: string
  initialPrompt?: PendingUserMessage
  header?: TitlebarHeader
  details?: (view: ThreadDetailsView) => ReactNode
  openDetails?: boolean
  placeholder?: string
  chat?: (view: ThreadChatView) => ReactNode
}) {
  const queryClient = useQueryClient()
  const config = useSessionConfig(sessionId)
  const toast = useToast()
  const reportHistoryError = useCallback((message: string) => {
    toast(`Couldn't load earlier history: ${message}`, 'danger')
  }, [toast])
  const cloud = useCloudSession()
  const cloudSource = isCloudApiSession() ? 'direct' : cloud.active ? 'attached' : undefined
  const detail = useSessionHistory(sessionId, reportHistoryError, cloudSource)
  const isCloudThreadView = Boolean(cloudSource) || detail.data?.session.backend === 'cloud'
  const accessDenied = isCloudThreadView && historyAccessDenied(detail.error)
  const isReadOnly = isCloudThreadView && cloud.active && isCloudViewerRole(cloud.user?.role)
  useComputerControl(sessionId, !isCloudThreadView)
  const voice = useVoiceMode(sessionId)
  const voiceEnabled = !isReadOnly && (!isCloudThreadView || cloud.capabilities.voice === true)
  const voiceAvailable = useQuery({ ...voiceAvailableQuery, enabled: voiceEnabled }).data
  const { start: startVoiceConversation } = voice
  const startVoice = useLocation({ select: (location) => location.state.startVoice })
  const navigate = useNavigate()
  useEffect(() => {
    if (!startVoice) return
    void navigate({ replace: true, state: (previous) => ({ ...previous, startVoice: undefined }) })
    startVoiceConversation()
  }, [navigate, startVoice, startVoiceConversation])
  const overview = useQuery({ ...sessionOverviewQuery(sessionId), enabled: !isCloudThreadView })
  const cloudPluginViews = useQuery({
    ...threadPluginViewsQuery(sessionId),
    enabled: isCloudThreadView && cloud.capabilities.thread_plugin_views === true,
  })
  const pluginViews = isCloudThreadView ? cloudPluginViews.data : overview.data?.plugin_views
  useEffect(() => {
    if (!isCloudThreadView) void queryClient.prefetchQuery(sessionRepoQuery(sessionId))
  }, [isCloudThreadView, queryClient, sessionId])
  const events = useQuery(sessionEventsQuery(sessionId))
  const shownCriticalErrors = useRef(new Set<string>())
  const [lastSessionEventAt, setLastSessionEventAt] = useState<string>()
  const notifyCriticalError = useCallback((message: string) => {
    const text = message.trim()
    if (!text) return
    const toastKey = `${sessionId}:${text}`
    if (shownCriticalErrors.current.has(toastKey)) return
    shownCriticalErrors.current.add(toastKey)
    toast(text, 'danger')
  }, [sessionId, toast])
  const notifySessionEventError = useCallback((event: SessionEvent) => {
    notifyCriticalError(sessionEventErrorMessage(event))
  }, [notifyCriticalError])
  const { paging } = detail

  const [planDecisionPending, setPlanDecisionPending] = useState(false)
  const [planDecisionError, setPlanDecisionError] = useState('')
  const seenRequestedRef = useRef(false)
  const detailSession = detail.data?.session
  const cloudRunId = isCloudThreadView ? detailSession?.run_id || sessionId : sessionCloudRunId(detailSession)
  const swarm = useQuery({ ...swarmQuery(sessionId), enabled: !!detailSession && !accessDenied && (!isCloudThreadView || cloud.capabilities.swarm === true) })
  const sideChatAvailable = isCodexACPSession(detailSession)
  const canvas = detailSession?.runtime_ref?.artifact_surface === 'canvas'
  // A canvas shows the agent's work on the board, so its browser stays out of
  // sight until the user opens it. Other threads follow it once they are known.
  const environmentId = detailSession?.source_type === ENVIRONMENT_SETUP_SOURCE ? detailSession.source_id : undefined
  const sidePanel = useSidePanelState(sessionId, { sideChatAvailable, canvasAvailable: !canvas, startOpen: openDetails, pluginViews, followBrowser: Boolean(detailSession) && !canvas, environmentId, cloudRunId })
  const { open: panelOpen, mode: panelMode, toggleMode: togglePanel, openView } = sidePanel
  const handleSessionEvent = useCallback((event: SessionEvent) => {
    const at = event.at || new Date().toISOString()
    setLastSessionEventAt((current) => latestEventTimeISO(current, at))
    notifySessionEventError(event)
    if (isPanelPresentation(event.artifact)) openView(event.artifact)
  }, [notifySessionEventError, openView])
  useEffect(() => setLastSessionEventAt(undefined), [sessionId])
  useSessionEvents(sessionId, accessDenied ? undefined : detail.data, handleSessionEvent)
  const showDetails = useCallback(() => {
    if (!panelOpen || panelMode !== 'overview') togglePanel('overview')
  }, [panelOpen, panelMode, togglePanel])
  // Phone: the docked panel would crush the transcript to a sliver, so it
  // becomes a full-screen overlay (CSS `max-sm:w-full`) that slides in instead
  // of a column.
  const isMobile = useIsMobile()
  // On desktop the side panel floats as its own card beside the content card,
  // sizing itself against the row the two share.
  const panelSlot = useContext(SidePanelSlot)
  const floatPanel = !isMobile
  const { containerRef: panelContainerRef } = sidePanel
  useEffect(() => (floatPanel && panelSlot.row ? panelContainerRef(panelSlot.row) : undefined), [floatPanel, panelSlot.row, panelContainerRef])

  const { live, streaming, messages: transcriptMessages, send: sendLiveMessage, retry, discard, abort: abortLiveMessage } = useLiveSessionSend({
    sessionId,
    onCriticalError: notifyCriticalError,
    history: detail.data,
    initialPrompt,
  })
  const deliveryActions = useMemo(() => ({ retry, discard }), [retry, discard])
  const [bottomDockHeight, setBottomDockHeight] = useState(0)
  const transcriptBottomPadding = Math.max(bottomDockHeight + TRANSCRIPT_DOCK_GAP_PX, 160)
  const {
    scrollRef,
    attachScroll,
    showScrollToBottom,
    onScroll: onThreadScroll,
    onClickCapture: onThreadClickCapture,
    scrollToBottom,
    pinToBottom,
    pauseFollowing,
  } = useThreadAutoScroll({ resetKey: sessionId })
  const currentSession = detail.data?.session
  const queue = useSessionQueue({
    sessionId,
    session: currentSession,
    cloudQueue: detail.data?.cloud_queue,
    acpState: detail.data?.acp_state,
    streaming,
    onSend: sendLiveMessage,
  })
  const sendMessage = queue.onSend
  const composerContexts = useComposerContexts({
    storageKey: `${SESSION_DRAFT_KEY_PREFIX}${sessionId}`,
    storage: 'local',
    allowReply: Boolean(chat),
  })
  const canvasContexts = useCanvasContexts(composerContexts)
  const appContexts = useAppContexts(canvasContexts)
  // The composer sends its own contexts and clears them; any other send takes
  // what app views reported, and on a canvas the selection too.
  const { take: takeAppContexts } = appContexts
  const handleSend = useCallback<SendMessageHandler>((text, options = {}, restoreDraft) => {
    if (isReadOnly) return Promise.resolve()
    pinToBottom()
    return sendMessage(text, { ...options, contexts: options.contexts ?? [...(canvasContexts.present ? canvasContexts.contexts : []), ...takeAppContexts()] }, restoreDraft)
  }, [isReadOnly, pinToBottom, sendMessage, canvasContexts.present, canvasContexts.contexts, takeAppContexts])
  const appThread = useMemo<MCPAppThread>(() => ({
    id: sessionId,
    send: (text) => void handleSend(text),
    setModelContext: appContexts.report,
    expand: sidePanel.openApp,
    openView,
  }), [sessionId, handleSend, appContexts.report, sidePanel.openApp, openView])
  const markdownArtifacts = useMemo(() => ({ mode: 'source' as const, onSendPrompt: handleSend }), [handleSend])
  const artifactPanel = useMemo(() => ({ openArtifact: sidePanel.openArtifact, openPublishedApp: sidePanel.openPublishedApp }), [sidePanel.openArtifact, sidePanel.openPublishedApp])
  const threadFind = useThreadFind(sessionId, scrollRef, pauseFollowing)
  const { jumping, toMessage: jumpToMessage, toReply: jumpToReply } = useThreadJump(scrollRef, pauseFollowing)
  const jumpedMessageRef = useRef(0)

  const stopSession = useCallback(() => {
    if (isReadOnly) return
    // The turn runs detached server-side; clear the local stream state now.
    abortLiveMessage()
    void cancelSession(sessionId, isCloudThreadView)
      .catch(() => {})
      .finally(() => {
        queryClient.invalidateQueries({ queryKey: keys.sessionMessages(sessionId) })
        queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
        invalidateSessionTurnQueries(queryClient, sessionId, isCloudThreadView)
      })
  }, [abortLiveMessage, isCloudThreadView, isReadOnly, queryClient, sessionId])

  const clearGoal = useCallback(() => {
    if (isReadOnly) return
    void clearSessionGoal(sessionId)
      .then(() => queryClient.invalidateQueries({ queryKey: keys.sessionMessages(sessionId) }))
      .catch((error) => toast(error instanceof Error ? error.message : 'Could not turn Goal mode off', 'danger'))
  }, [isReadOnly, queryClient, sessionId, toast])

  const sendACPFallback = useCallback(async (
    targetSessionID: string,
    text: string,
    options: { planRequested?: boolean; parentVisible?: boolean } = {},
  ) => {
    if (targetSessionID === sessionId) {
      handleSend(text, { planRequested: options.planRequested })
      return
    }
    await answerSessionInteractiveResponse(targetSessionID, {
      text,
      plan_requested: options.planRequested,
      parent_visible: options.parentVisible,
    })
    // Never invalidate sessionEvents: its queryFn returns [], wiping the SSE cache.
    queryClient.invalidateQueries({ queryKey: keys.sessionMessages(targetSessionID) })
    queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
    queryClient.invalidateQueries({ queryKey: keys.usage })
  }, [handleSend, queryClient, sessionId])

  const answerPlanApproval = useCallback(async (
    approval: PlanApprovalAction,
    action: 'implement' | 'clarify',
    text = '',
  ) => {
    if (isReadOnly) return
    const parentVisible = approval.sessionId !== sessionId
    if (approval.type === 'message') {
      await sendACPFallback(
        approval.sessionId,
        action === 'implement' ? 'Implement the plan.' : text,
        {
          planRequested: action === 'clarify',
          parentVisible,
        },
      )
      return
    }

    if (action === 'implement') {
      await answerSessionInteractiveResponse(approval.sessionId, {
        request_id: approval.requestId,
        option_id: approval.approveOptionId,
        parent_visible: parentVisible,
      })
    } else {
      await answerSessionInteractiveResponse(approval.sessionId, {
        request_id: approval.requestId,
        option_id: approval.clarifyOptionId,
        text,
        plan_requested: true,
        parent_visible: parentVisible,
      })
    }
    queryClient.invalidateQueries({ queryKey: keys.sessionMessages(approval.sessionId) })
    queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
    queryClient.invalidateQueries({ queryKey: keys.usage })
  }, [isReadOnly, queryClient, sendACPFallback, sessionId])

  const uploadAttachment = useCallback(
    (file: File) => {
      if (isReadOnly) return Promise.reject(new Error('View-only access'))
      return uploadSessionFile(sessionId, file, {
        cloudRunId: isCloudThreadView ? detailSession?.run_id || sessionId : undefined,
      })
    },
    [detailSession?.run_id, isCloudThreadView, isReadOnly, sessionId],
  )

  const handleSideChatSend = useCallback(async (
    sideChatID: string,
    message: string,
    options: SendMessageOptions = {},
  ) => {
    if (isReadOnly) return
    const uploaded = options.files?.length
      ? await Promise.all(options.files.map((file) => uploadAttachment(file)))
      : []
    const prepared = preparedSendMessage(options, uploaded)
    await sendSessionSideChat(sessionId, {
      id: sideChatID,
      message,
      contexts: prepared.contexts,
      attachment_ids: prepared.attachments.map((attachment) => attachment.id),
    })
    await queryClient.refetchQueries({ queryKey: keys.sessionMessages(sessionId) })
  }, [isReadOnly, queryClient, sessionId, uploadAttachment])



  useEffect(() => {
    if (seenRequestedRef.current || !detail.isSuccess) return
    if (isCloudThreadView && (!detail.data.session.unread || isReadOnly)) return
    seenRequestedRef.current = true
    void markSessionSeen(sessionId, {
      isCloud: isCloudThreadView,
      unread: detail.data.session.unread,
      lastReadSeq: detail.data.server_head_seq ?? detail.data.latest_event_seq,
      readOnly: isReadOnly,
    }).then((marked) => {
      if (marked) invalidateSessionLists(queryClient)
    })
  }, [detail.data, detail.isSuccess, isCloudThreadView, isReadOnly, sessionId, queryClient])

  // A deep link jumps once. Without this the effect re-fires on every streamed
  // update and drags the reader back to the linked message after they have
  // navigated away from it.
  useEffect(() => {
    if (!detail.isSuccess || !message || jumpedMessageRef.current === message) return
    const loaded = chat
      ? detail.data.events.some((event) => event.room_message && (event.source_seq ?? event.seq) === message)
      : detail.data.messages.some((item) => item.seq === message)
    if (!loaded) {
      if (paging.hasEarlier && !paging.loading) void paging.loadEarlier()
      return
    }
    jumpedMessageRef.current = message
    jumpToMessage(message)
  }, [chat, detail.data, detail.isSuccess, jumpToMessage, paging, message])

  const data = detail.data
  const overviewData = overview.data ?? (overview.isError ? undefined : EMPTY_OVERVIEW)
  const derived = useMemo(
    () => (data ? deriveSessionView(data, events.data, overviewData) : undefined),
    [data, events.data, overviewData],
  )
  const canvasChat = useCanvasChat(canvas, Boolean(derived?.hasBlockingPendingPermission), isMobile)
  if (detail.isPending) {
    return <PendingSessionHistory sessionId={sessionId} initialPrompt={initialPrompt} />
  }

  if (detail.isError && (!detail.data || accessDenied)) {
    return (
      <EmptyState title="Couldn't load this session">
        <Button
          className="mt-2 min-h-10"
          variant="primary"
          onClick={() => void detail.refetch()}
        >
          Retry
        </Button>
      </EmptyState>
    )
  }

  if (!derived) return null // unreachable: derived exists whenever detail.data does
  const { session, messages } = detail.data
  const {
    transcriptEvents,
    displayEvents,
    activity,
    retrying,
    planAvailable,
    planActive,
    goalAvailable,
    goalActive,
    goalRequested,
    goal,
    hasBlockingPendingPermission,
    latestPlanDecisionSurface,
    planDecisionApproval,
    planDecisionIsCurrent,
    panelProgress,
    providerSubagents,
    spawnedThreads,
    sideChatEvents,
  } = derived
  const showPlanDecision = Boolean(
    latestPlanDecisionSurface?.awaitingApproval &&
      planDecisionApproval &&
      planDecisionIsCurrent &&
      !streaming &&
      !live &&
      !hasBlockingPendingPermission,
  )
  const sessionError = session.status === 'error'
    ? session.error?.trim() || detail.data.acp_error?.trim() || 'Unknown error.'
    : ''
  const visibleSessionError = sessionError || live?.error?.trim() || ''
  const sessionErrorContext = [session.model_provider, session.model].filter(Boolean).join(' · ')
  const isACP = session.runtime === 'acp'
  // Covers turns started elsewhere (parent-triggered, or refresh mid-turn).
  const sessionRunning = queue.sessionRunning
  const pendingSteer = session.pending_steer_message
  const empty = transcriptMessages.length === 0 && transcriptEvents.length === 0 && !visibleSessionError && !sessionRunning
  const sendError = transcriptMessages.findLast((message) => message.delivery?.error)?.delivery?.error
  const goalStatusVisible = goalActive
  const canContinueFromInlineError =
    !isReadOnly && isACP && !sessionRunning && !streaming && (!live || Boolean(live.error)) && !hasBlockingPendingPermission
  const continueErrorAction: SessionErrorAction | undefined =
    canContinueFromInlineError ? {
      label: 'Continue',
      icon: <Play size={13} aria-hidden />,
      onClick: () => handleSend('Continue'),
      title: 'Continue this thread',
    } : undefined
  const errorNotice = visibleSessionError ? (
    <SessionErrorNotice
      message={visibleSessionError}
      context={sessionError ? sessionErrorContext : undefined}
      className="mt-5"
      action={continueErrorAction}
    />
  ) : null

  const overviewLabel = details ? 'Details' : undefined
  // Docked, never overlapping: the chat pane flexes and stays centered
  // between the sidebar and this panel.
  const canvasBoard = (target?: CanvasTarget) => <ThreadCanvas page={target?.page ?? page} item={target ? target.item : item} navigationKey={target?.navigationKey ?? navigationKey} onPage={canvasContexts.onPage} sessionId={session.id} cloudRunId={cloudRunId} inset={canvas && canvasChat.shown ? canvasChat.width + 8 : 0} working={sessionRunning} bindSelection={canvasContexts.bindSelection} onSelect={canvasContexts.onSelect} onPrompt={handleSend} />
  const sidePanelDrawer = (
    <SidePanelDrawer panel={sidePanel} isMobile={isMobile}>
      <SidePanel
        canvas={canvasBoard}
        launcher={<SidePanelLauncher session={session} messages={messages} events={displayEvents} live={live}
          readCanvas={!canvas && !isCloudThreadView} working={sessionRunning} sideChatAvailable={sideChatAvailable}
          onAdd={sidePanel.addTab} onOpenFile={sidePanel.openFile}
        />}
        session={session}
        cloudRunId={cloudRunId}
        progress={panelProgress}
        subagents={providerSubagents}
        spawnedThreads={spawnedThreads}
        working={sessionRunning}
        asking={hasBlockingPendingPermission}
        panel={sidePanel}
        sideChatAvailable={sideChatAvailable}
        sideChatEvents={sideChatEvents}
        overview={details?.({ agentSession: derived.agentSession, working: sessionRunning, threads: spawnedThreads, subagents: providerSubagents })}
        overviewLabel={overviewLabel}
        onAddBrowserAnnotation={isReadOnly ? undefined : composerContexts.addBrowserAnnotation}
        onUploadAttachment={isReadOnly ? undefined : uploadAttachment}
        onSend={handleSend}
        onQueuePrompt={isReadOnly ? () => Promise.resolve() : queue.onQueuePrompt}
        onQueueAction={isReadOnly ? () => Promise.resolve() : queue.onQueueAction}
        onSendSideChat={handleSideChatSend}
      />
    </SidePanelDrawer>
  )

  return (
    <MCPAppThreadContext value={appThread}>
    <MessageDeliveryActions value={deliveryActions}>
    <MarkdownArtifactContext value={markdownArtifacts}>
    <ArtifactPanelContext value={artifactPanel}>
    <FileReaderLinkProvider sessionId={session.id} cloudRunId={cloudRunId} documentPath={session.runtime_ref?.cwd ? `${session.runtime_ref.cwd}/` : undefined} onOpen={sidePanel.openFile}>
      <PreviewLinkProvider onOpen={sidePanel.openPreview}>
        {/* Phone: the closed side panel slides off to the right (translateX 100%);
            clip horizontal overflow so it can't be revealed by scrolling.
            Desktop: the thread reaches up under the card's floating title row
            so messages scroll beneath it. */}
        <FileDropScope ref={canvas || floatPanel ? undefined : sidePanel.containerRef} className="relative -mt-[var(--titlebar-height,0px)] flex h-[calc(100%+var(--titlebar-height,0px))] max-sm:overflow-x-clip">
          <SessionTitlebar
            session={session}
            isMobile={isMobile}
            panel={sidePanel}
            sideChatAvailable={sideChatAvailable}
            pluginViews={pluginViews}
            swarmAvailable={Boolean(swarm.data)}
            header={header}
            overviewLabel={overviewLabel}
          />
          {/* Phone: the open panel covers the chat full-width, so the only
              non-panel area left is the title bar. This catches taps on its empty
              space (the header controls sit above it) to dismiss the panel. */}
          {isMobile && sidePanel.open ? (
            <div className="fixed inset-0 z-scrim" aria-hidden onClick={sidePanel.close} />
          ) : null}

          {/* A canvas thread's chat floats over the board's left edge as its own
              card, 8px in, as Figma's panels do. Hiding it sinks the transcript
              into the composer, which stays; the board never moves. */}
          <div style={canvas ? { width: canvasChat.width } : undefined} className={`min-w-0 ${canvas ? `canvas-chat-card absolute bottom-2 left-2 top-[calc(var(--titlebar-height,0px)+0.5rem)] z-10 ${canvasChat.shown ? 'shown' : 'pointer-events-none'}` : 'relative h-full flex-1'}`}>
            {canvas && canvasChat.shown && !isMobile ? <HorizontalResizeHandle
              label="Resize canvas chat"
              side="right"
              width={canvasChat.width}
              minWidth={canvasChat.minWidth}
              maxWidth={canvasChat.maxWidth}
              disabled={false}
              onResizeStart={() => canvasChat.setResizing(true)}
              onResize={canvasChat.resize}
              onResizeEnd={() => canvasChat.setResizing(false)}
            /> : null}
            <div
              ref={attachScroll}
              inert={!canvasChat.shown}
              className={`scrollbar-quiet relative z-0 h-full scroll-pt-[var(--titlebar-height,0px)] overflow-y-auto ${canvas ? `canvas-chat${canvasChat.shown ? '' : ' collapsed'}` : ''}`}
              onScroll={onThreadScroll}
              onClickCapture={onThreadClickCapture}
            >
              <div
                ref={threadFind.rootRef}
                className={canvas ? 'px-4 pt-6' : `${THREAD_COLUMN_CLASS} pt-[calc(var(--titlebar-height,0px)+1.5rem)]`}
                style={{ paddingBottom: transcriptBottomPadding }}
              >
                {chat ? (
                  <>
                    {chat({
                      empty: empty && !paging.hasEarlier && detail.data.latest_event_seq === 0,
                      messages: transcriptMessages,
                      events: displayEvents,
                      scrollRef,
                      paging,
                      working: sessionRunning,
                      send: handleSend,
                      showDetails,
                      revealAll: jumping,
                      isCloud: isCloudThreadView,
                      isReadOnly,
                      startReply: composerContexts.setReply,
                      jumpToReply,
                    })}
                    {errorNotice}
                  </>
                ) : empty ? (
                  <EmptyState title="Start the conversation">
                    <p>Messages stream in live as your assistant thinks and works.</p>
                  </EmptyState>
                ) : (
                  <>
                    <Transcript
                      scrollRef={scrollRef}
                      key={session.id}
                      messages={transcriptMessages}
                      events={displayEvents}
                      sessionId={session.id}
                      groupTurns={isACP}
                      working={sessionRunning}
                      findActive={threadFind.open && Boolean(threadFind.query.trim())}
                      revealAll={jumping}
                      errorAction={visibleSessionError ? undefined : continueErrorAction}
                      onArtifactPrompt={handleSend}
                      paging={paging}
                      tail={
                        isACP ? (
                          <>
                            {pendingSteer ? <PendingSteerBubble prompt={pendingSteer} /> : null}
                            <SessionLivenessIndicator
                              agent={session.runtime_ref?.agent}
                              running={sessionRunning}
                              activity={activity}
                              retrying={retrying}
                              activeOperation={detail.data?.acp_active_operation}
                              updatedAt={session.updated_at}
                              lastActivityAt={latestEventTimeISO(lastSessionEventAt, live?.at)}
                            />
                          </>
                        ) : null
                      }
                    />
                    {errorNotice}
                  </>
                )}
              </div>
            </div>
            {chat || canvas ? null : (
              <ThreadOutline
                messages={transcriptMessages}
                events={displayEvents}
                scrollRef={scrollRef}
                onSelect={jumpToMessage}
              />
            )}
            <ThreadFindBar find={threadFind} />
            {!isReadOnly ? <SelectionContextToolbar scrollRef={scrollRef} onAdd={composerContexts.addSelection} /> : null}

            {showPlanDecision && planDecisionError ? (
              <p className="absolute inset-x-0 bottom-32 mx-auto max-w-[640px] rounded-card bg-danger-soft px-3 py-2 text-sm text-danger select-text">
                {planDecisionError}
              </p>
            ) : null}
            <BottomDock
              before={<ScrollToBottomButton visible={showScrollToBottom && canvasChat.shown} onClick={scrollToBottom} />}
              compact={canvas}
              floating={!canvasChat.shown}
              onHeightChange={setBottomDockHeight}
            >
              <VoiceMode voice={voice} face={voice.bot?.avatar ?? null} />
              {isReadOnly ? (
                <div className="rounded-card border border-border bg-surface px-4 py-3 text-center text-[13px] text-ink-3">
                  View-only access — you can read this thread and its files, but cannot send messages.
                </div>
              ) : showPlanDecision ? (
                <PlanDecisionCard
                  pending={planDecisionPending}
                  onImplement={() => {
                    if (!planDecisionApproval) return
                    setPlanDecisionPending(true)
                    setPlanDecisionError('')
                    void answerPlanApproval(planDecisionApproval, 'implement')
                      .catch((err: Error) => setPlanDecisionError(err.message || 'Sending the approval failed.'))
                      .finally(() => setPlanDecisionPending(false))
                  }}
                  onClarify={(text) => {
                    if (!planDecisionApproval) return
                    setPlanDecisionPending(true)
                    setPlanDecisionError('')
                    void answerPlanApproval(planDecisionApproval, 'clarify', text)
                      .catch((err: Error) => setPlanDecisionError(err.message || 'Sending the reply failed.'))
                      .finally(() => setPlanDecisionPending(false))
                  }}
                />
              ) : (
                <>
                  {goalStatusVisible ? <GoalStatusBar goal={goal} /> : null}
                  {isCloudThreadView ? (
                    <CloudSpendBanner
                      capError={[live?.error, sendError].find((error) => error && isSpendCapError(new Error(error))) ?? null}
                    />
                  ) : null}
                  <Composer
                    placeholder={canvasContexts.present ? canvasContexts.placeholder : placeholder}
                    streaming={sessionRunning}
                    suggestedPrompt={derived.suggestedPrompt}
                    commands={derived.agentSession?.commands ?? undefined}
                    optionsSlot={<NativeModelOptions options={derived.agentSession?.config_options} running={sessionRunning} pending={config.isPending} onChange={(id, value) => config.mutate({ id, value })} />}
                    chat={chat !== undefined}
                    planAvailable={planAvailable}
                    planModeActive={Boolean(live?.planRequested) || planActive}
                    goalControlVisible
                    goalAvailable={goalAvailable}
                    goalEngaged={goalRequested || goalActive}
                    queuedPrompts={queue.queuedPrompts}
                    draftStorageKey={`${SESSION_DRAFT_KEY_PREFIX}${session.id}`}
                    fileRoot={session.runtime_ref?.cwd}
                    attachmentSessionId={session.id}
                    contexts={appContexts.contexts}
                    onRemoveContext={appContexts.removeContext}
                    onReplaceContexts={appContexts.replaceContexts}
                    onSend={handleSend}
                    onQueuePrompt={queue.onQueuePrompt}
                    onStop={chat ? undefined : stopSession}
                    onClearGoal={clearGoal}
                    onVoice={voiceEnabled && voiceAvailable && voice.phase === 'off' ? voice.start : undefined}
                    voiceActive={voice.phase !== 'off'}
                    onUploadAttachment={uploadAttachment}
                    attachable={!canvas}
                    leftSlot={canvas ? <CanvasChatToggle chat={canvasChat} /> : undefined}
                    onSteerQueuedPrompt={queue.onSteerQueuedPrompt}
                    onDeleteQueuedPrompt={queue.onDeleteQueuedPrompt}
                    onEditQueuedPrompt={queue.onEditQueuedPrompt}
                    onReorderQueuedPrompts={queue.onReorderQueuedPrompts}
                  />
                </>
              )}
            </BottomDock>
          </div>
          <div ref={canvas && !floatPanel ? sidePanel.containerRef : undefined} className={canvas ? 'flex h-full min-w-0 flex-1' : 'contents'}>
            {canvas ? (
              <div ref={canvasChat.containerRef} className={`relative h-full min-w-0 flex-1${canvasChat.resizing ? ' canvas-chat-resizing' : ''}`}>
                {canvasBoard()}
              </div>
            ) : null}

            {floatPanel ? panelSlot.slot && createPortal(sidePanelDrawer, panelSlot.slot) : sidePanelDrawer}
          </div>
        </FileDropScope>
      </PreviewLinkProvider>
    </FileReaderLinkProvider>
    </ArtifactPanelContext>
    </MarkdownArtifactContext>
    </MessageDeliveryActions>
    </MCPAppThreadContext>
  )
}
