import { useState, type ReactNode } from 'react'
import { isCloudApiSession } from '@/lib/api/client'
import { sessionCloudRunId } from '@/lib/api/sessions'
import type { Attachment, QueuedAction, Session, SessionEvent } from '@/lib/api/types'
import type { BrowserAnnotation } from '@/lib/messageContext'
import type { ProviderSubagentView } from '@/lib/providerSubagents'
import { MCPAppFrame } from '@/components/apps/MCPAppFrame'
import { PublishedAppPanel } from '@/components/apps/PublishedAppPanel'
import { SaveAsAppMenu } from '@/components/apps/SaveAsApp'
import { ArtifactFrame } from '@/components/artifacts/ArtifactFrame'
import { EnvironmentEditor } from '@/components/environments/EnvironmentEditor'
import { ViewPanel } from '@/components/session/ViewPanel'
import { BrowserPanelSlot } from '@/components/browser/BrowserWorkspace'
import type { SendMessageHandler, SendMessageOptions } from '@/lib/sendMessage'
import type { SpawnedThreadView } from '@/lib/spawnedThreads'
import type { TaskSurface } from '@/lib/taskSurface'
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
import { SidePanelCloseGuard, type useSidePanelState } from '@/components/session/SidePanelState'

function TabBody({ id, active, visible, children }: { id: string; active: boolean; visible: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(visible)
  if (visible && !mounted) setMounted(true)
  return <div id={`panel-body-${id}`} role="tabpanel" aria-labelledby={`panel-tab-${id}`} hidden={!active} inert={!visible} className="min-h-0 flex-1">
    {mounted ? children : null}
  </div>
}

export function SidePanel({
  session, panel, progress, subagents, spawnedThreads, working, asking,
  sideChatAvailable, sideChatEvents, onAddBrowserAnnotation, onUploadAttachment,
  onSend, onQueuePrompt, onQueueAction, onSendSideChat, overview, overviewLabel, canvas, launcher,
}: {
  session: Session
  canvas: (target?: CanvasTarget) => ReactNode
  launcher: ReactNode
  panel: ReturnType<typeof useSidePanelState>
  progress?: TaskSurface
  subagents: ProviderSubagentView[]
  spawnedThreads: SpawnedThreadView[]
  working: boolean
  asking: boolean
  sideChatAvailable: boolean
  sideChatEvents: SessionEvent[]
  onAddBrowserAnnotation?: (annotation: BrowserAnnotation, screenshot?: Attachment) => void
  onUploadAttachment?: (file: File) => Promise<Attachment>
  onSend: SendMessageHandler
  onQueuePrompt: SendMessageHandler
  onQueueAction: (action: QueuedAction, label: string) => Promise<void>
  onSendSideChat: (sideChatID: string, message: string, options?: SendMessageOptions) => Promise<void>
  overview?: ReactNode
  overviewLabel?: string
}) {
  const isMobile = useIsMobile()
  const isCloudSession = session.backend === 'cloud' || isCloudApiSession()
  const cloudRunId = sessionCloudRunId(session)
  return (
    <div className="flex h-full min-h-0 flex-col" data-thread-find-shortcuts="off">
      {/* Desktop: the open panel's own header carries its tabs and the controls
          that close it; phones keep both in the titlebar. */}
      {!isMobile ? (
        <div className="flex h-10 shrink-0 items-center justify-end gap-1 px-1.5">
          {panel.mode === 'tabs' ? <SidePanelTabs
            tabs={panel.tabs}
            activeId={panel.activeTab?.id}
            sideChatAvailable={sideChatAvailable}
            onSelect={panel.selectTab}
            onReorder={panel.reorderTabs}
            onClose={panel.closeTab}
            onAdd={panel.addTab}
            onDuplicate={panel.duplicateTab}
          /> : null}
          {panel.open ? <SidePanelControl open mode={panel.mode} overviewLabel={overviewLabel} onToggle={panel.toggleMode} /> : null}
        </div>
      ) : null}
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
              onQueuePrompt={onQueuePrompt}
              onQueueAction={onQueueAction}
              onOpenDiff={panel.openDiff}
            />
          )}
        </div>
      ) : null}
      <div hidden={panel.mode !== 'tabs'} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {panel.open && panel.mode === 'tabs' && !panel.tabs.length ? launcher : null}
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
              {tab.kind === 'preview' ? (
                <BrowserPanelSlot
                  sessionId={tab.id}
                  visible={visible}
                  onAddBrowserAnnotation={onAddBrowserAnnotation}
                  onUploadAttachment={onUploadAttachment}
                />
              ) : tab.kind === 'canvas' ? (
                <div className="canvas-panel relative h-full">{canvas(tab.target)}</div>
              ) : tab.kind === 'terminal' ? (
                <TerminalPanel session={session} visible={visible} />
              ) : tab.kind === 'file' ? (
                <SidePanelCloseGuard value={(guard) => panel.registerCloseGuard(tab.id, guard)}>
                  <FileReaderPanel sessionId={session.id} cloudRunId={cloudRunId} fileRef={tab.file} visible={visible} working={working} onOpenFile={panel.openFile} onClose={panel.close} />
                </SidePanelCloseGuard>
              ) : tab.kind === 'diff' ? (
                <CodeDiffPanel sessionId={session.id} visible={visible} isCloud={isCloudSession} repo={tab.repo} onSelectRepo={panel.openDiff} />
              ) : tab.kind === 'app' ? (
                <MCPAppFrame app={tab.app} file={tab.file} call={tab.call} active={visible} />
              ) : tab.kind === 'artifact' ? (
                <div className="scrollbar-quiet h-full overflow-auto px-4 pb-4">
                  <div className="flex justify-end py-1">
                    <SaveAsAppMenu label="Artifact actions" threadId={session.id} source={{ sourceKey: tab.id, bundle: () => ({ title: tab.artifact.title, kind: 'artifact', html: tab.artifact.code }) }} />
                  </div>
                  <ArtifactFrame input={tab.artifact} onSendPrompt={(text) => void onSend(text)} onOpenLink={panel.openFile} />
                </div>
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
