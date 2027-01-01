import { Maximize2, Minimize2 } from 'lucide-react'
import { Activity, useContext, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { IconSwap } from '@/components/ui/IconSwap'
import { SidePanelExpansion } from '@/lib/sidePanelSlot'
import type { Attachment, Session, SessionEvent } from '@/lib/api/types'
import type { QueueAppender } from '@/lib/hooks/useSessionQueue'
import type { BrowserAnnotation } from '@/lib/messageContext'
import type { ProviderSubagentView } from '@/lib/providerSubagents'
import { MCPAppFrame } from '@/components/apps/MCPAppFrame'
import { PublishedAppPanel } from '@/components/apps/PublishedAppPanel'
import { EnvironmentEditor } from '@/components/environments/EnvironmentEditor'
import { ViewPanel } from '@/components/session/ViewPanel'
import { BotThreadQuestions } from '@/components/bots/BotThreads'
import { BrowserPanelSlot } from '@/components/browser/BrowserWorkspace'
import type { SendMessageHandler, SendMessageOptions } from '@/lib/sendMessage'
import type { SpawnedThreadView } from '@/lib/spawnedThreads'
import type { TaskSurface } from '@/lib/taskSurface'
import { ArtifactBlock } from '@/components/session/ArtifactBlock'
import { SidePanelShell } from '@/components/session/SidePanelShell'
import { CodeDiffPanel } from '@/components/session/CodeDiffPanel'
import { FileReaderPanel } from '@/components/session/FileReaderPanel'
import { OverviewPanel } from '@/components/session/OverviewPanel'
import { SideChatPanel } from '@/components/session/SideChatPanel'
import { TerminalPanel } from '@/components/session/TerminalPanel'
import { SidePanelControl } from '@/components/session/SidePanelControl'
import { SwarmOverviewPanel } from '@/components/session/SwarmOverviewPanel'
import { SidePanelTabs } from '@/components/session/SidePanelTabs'
import type { CanvasTarget } from '@/lib/sidePanelTabs'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { SidePanelTabBody, type useSidePanelState } from '@/components/session/SidePanelState'

function TabBody({ id, active, visible, children }: { id: string; active: boolean; visible: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(visible)
  if (visible && !mounted) setMounted(true)
  return <div id={`panel-body-${id}`} role="tabpanel" aria-labelledby={`panel-tab-${id}`} hidden={!active} inert={!visible} className="min-h-0 flex-1">
    {mounted ? children : null}
  </div>
}

export function SidePanel({
  session, cloudRunId, panel, progress, subagents, spawnedThreads, working, asking,
  sideChatEvents, onAddBrowserAnnotation, onUploadAttachment,
  onSend, queue, onSendSideChat, overview, overviewLabel, canvas, newTab, thread,
}: {
  session: Session
  cloudRunId?: string
  canvas: (target?: CanvasTarget) => ReactNode
  newTab: ReactNode
  thread: (id: string, questions: ReactNode) => ReactNode
  panel: ReturnType<typeof useSidePanelState>
  progress?: TaskSurface
  subagents: ProviderSubagentView[]
  spawnedThreads: SpawnedThreadView[]
  working: boolean
  asking: boolean
  sideChatEvents: SessionEvent[]
  onAddBrowserAnnotation?: (annotation: BrowserAnnotation, screenshot?: Attachment) => void
  onUploadAttachment?: (file: File) => Promise<Attachment>
  onSend?: SendMessageHandler
  queue?: QueueAppender
  onSendSideChat: (sideChatID: string, message: string, options?: SendMessageOptions) => Promise<void>
  overview?: ReactNode
  overviewLabel?: string
}) {
  const isMobile = useIsMobile() && !panel.embedded
  const isCloudSession = Boolean(cloudRunId)
  return (
    <div className="flex h-full min-h-0 flex-col" data-thread-find-shortcuts="off">
      {!isMobile && <PanelHeader panel={panel} overviewLabel={overviewLabel} />}
      {panel.open && panel.mode === 'overview' ? (
        <div className="min-h-0 flex-1">
          {overview ?? (
            <OverviewPanel
              session={session}
              progress={progress}
              subagents={subagents}
              spawnedThreads={spawnedThreads}
              working={working}
              onSend={onSend}
              queue={queue}
              onOpenDiff={panel.openDiff}
            />
          )}
        </div>
      ) : null}
      <div hidden={panel.mode !== 'tabs'} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {panel.open && panel.mode === 'tabs' && !panel.tabs.length ? newTab : null}
        {panel.tabs.map((tab) => {
          const active = panel.activeTab?.id === tab.id
          const visible = panel.open && panel.mode === 'tabs' && active
          return (
            <TabBody
              key={tab.id}
              id={tab.id}
              active={active}
              visible={visible}
            >
              {tab.kind === 'new' ? newTab : tab.kind === 'preview' ? (
                <BrowserPanelSlot
                  sessionId={tab.id}
                  visible={visible}
                  onShowTab={panel.showPreview}
                  onAddBrowserAnnotation={onAddBrowserAnnotation}
                  onUploadAttachment={onUploadAttachment}
                />
              ) : tab.kind === 'thread' ? (
                <Activity mode={visible ? 'visible' : 'hidden'}>
                  <div data-thread-input="" className="relative h-full overflow-hidden [--titlebar-height:0px]">
                    {thread(tab.threadId, <BotThreadQuestions botId={session.id} threadId={tab.threadId} />)}
                  </div>
                </Activity>
              ) : tab.kind === 'canvas' ? (
                <div className="canvas-panel relative h-full">{canvas(tab.target)}</div>
              ) : tab.kind === 'terminal' ? (
                <TerminalPanel session={session} visible={visible} />
              ) : tab.kind === 'file' ? (
                <SidePanelTabBody value={panel.tabBody(tab.id)}>
                  <FileReaderPanel sessionId={session.id} cloudRunId={cloudRunId} fileRoot={session.runtime_ref?.cwd} fileRef={tab.file} visible={visible} working={working} onSend={onSend} onOpenFile={panel.openFile} />
                </SidePanelTabBody>
              ) : tab.kind === 'diff' ? (
                <CodeDiffPanel sessionId={session.id} visible={visible} isCloud={isCloudSession} repo={tab.repo} onSelectRepo={panel.openDiff} />
              ) : tab.kind === 'app' ? (
                <MCPAppFrame app={tab.app} file={tab.file} call={tab.call} active={visible} />
              ) : tab.kind === 'widget' ? (
                <SidePanelShell scroll className="items-center px-4 pb-4">
                  <ArtifactBlock artifact={tab.widget} onSendPrompt={visible ? onSend : undefined} />
                </SidePanelShell>
              ) : tab.kind === 'published-app' ? (
                <PublishedAppPanel appId={tab.app.id} />
              ) : tab.kind === 'environment' ? (
                <EnvironmentEditor environmentId={tab.environmentId} agentWorking={working} />
              ) : tab.kind === 'swarm' ? (
                <SwarmOverviewPanel key={session.id} threadId={session.id} visible={visible} />
              ) : tab.kind === 'view' ? (
                <ViewPanel sessionId={session.id} cloudRunId={cloudRunId} view={tab.view} visible={visible} working={working} asking={asking} onOpenFile={panel.openFile} onOpenView={panel.openView} />
              ) : (
                <SideChatPanel
                  sessionId={session.id}
                  events={sideChatEvents}
                  visible={visible}
                  fileRoot={session.runtime_ref?.cwd}
                  onUploadAttachment={onUploadAttachment}
                  onSend={onSendSideChat}
                />
              )}
            </TabBody>
          )
        })}
      </div>
    </div>
  )
}

function PanelHeader({ panel, overviewLabel }: { panel: ReturnType<typeof useSidePanelState>; overviewLabel?: string }) {
  const expansion = useContext(SidePanelExpansion)
  const expanded = expansion?.expanded
  const label = expanded ? 'Exit full view' : 'Expand side panel'
  return (
    <div className="titlebar-drag flex h-[52px] shrink-0 items-center justify-end gap-1 px-2">
      {expanded && <div className="mr-auto pl-1.5">{expansion.navigation}</div>}
      {panel.mode === 'tabs' ? <SidePanelTabs
        tabs={panel.tabs}
        activeId={panel.activeTab?.id}
        onSelect={panel.selectTab}
        onReorder={panel.reorderTabs}
        onClose={panel.closeTab}
        onAdd={panel.addTab}
        onDuplicate={panel.duplicateTab}
        tabMenu={panel.tabMenu}
      /> : null}
      {panel.open && (
        <div className="flex shrink-0 items-center gap-1">
          {expansion && (
            <Button
              size="sm"
              className={expanded ? 'h-10! whitespace-nowrap' : 'size-7! rounded-lg! px-0! pointer-coarse:size-10!'}
              aria-label={label}
              title={label}
              onClick={() => expansion.setExpanded(!expanded)}
            >
              <span className="grid"><IconSwap id={label}>{expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</IconSwap></span>
              {expanded && label}
            </Button>
          )}
          <SidePanelControl open mode={panel.mode} overviewLabel={overviewLabel} onToggle={panel.toggleMode} />
        </div>
      )}
    </div>
  )
}
