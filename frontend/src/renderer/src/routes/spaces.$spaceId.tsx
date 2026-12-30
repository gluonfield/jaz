import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { Folder, FolderMinus, PanelRight, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { ProjectDocumentPanel } from '@/components/projects/ProjectDocumentPanel'
import { ProjectFilesPanel } from '@/components/projects/ProjectFilesPanel'
import { ProjectHeading } from '@/components/projects/ProjectHeading'
import { ProjectPanelAside, useProjectPanelLayout } from '@/components/projects/ProjectPanel'
import { ProjectSettingsPanel } from '@/components/projects/ProjectSettingsPanel'
import { useProjectSettings } from '@/components/projects/projectMutations'
import { CloudSpendBanner } from '@/components/session/CloudSpendBanner'
import { ComposerCard } from '@/components/session/Composer'
import { FastModeOption } from '@/components/session/NativeModelOptions'
import { AgentModelControls, useNewThreadControls } from '@/components/session/useNewThreadControls'
import { RuntimeBadge } from '@/components/sidebar/RuntimeBadge'
import { sessionLabel, StateMark } from '@/components/sidebar/SessionRow'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { FileDropScope } from '@/components/ui/FileDrop'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import { appsQuery } from '@/lib/api/apps'
import { instructionSource } from '@/lib/api/cloudInstructions'
import { isSpendCapError } from '@/lib/api/cloudUsage'
import { projectMemorySource, projectQuery, projectsQuery } from '@/lib/api/projects'
import { deleteSession, moveSessionToSpace, sidebarSessionsQuery } from '@/lib/api/sessions'
import { useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import type { SendMessageOptions } from '@/lib/sendMessage'
import { submitNewSession } from './-newSessionSubmission'

export const Route = createFileRoute('/spaces/$spaceId')({
  component: ProjectRoute,
})

// Each project gets its own page state: its open tab, draft and unsaved edits.
function ProjectRoute() {
  const { spaceId } = Route.useParams()
  return <ProjectPage key={spaceId} spaceId={spaceId} />
}

type ProjectTab = 'chats' | 'files' | 'instructions' | 'memory' | 'apps' | 'settings'

function formatRelativeDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function ProjectPage({ spaceId }: { spaceId: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const isMobile = useIsMobile()
  const cloudOnly = useIsCloudOnly()
  const isCloud = useCloudSession().active || cloudOnly

  const [tab, setTab] = useState<ProjectTab>('chats')
  const [creating, setCreating] = useState(false)
  const [spendCapError, setSpendCapError] = useState<string | null>(null)
  const panel = useProjectPanelLayout(isMobile)

  const detail = useQuery(projectQuery(spaceId))
  const listed = useQuery(projectsQuery)
  const project = detail.data ?? listed.data?.find((item) => item.id === spaceId)
  const settings = useProjectSettings(spaceId, project)
  const shown = settings.project
  const viewer = project?.role === 'viewer'
  const sessions = useQuery(sidebarSessionsQuery)
  const apps = useQuery({ ...appsQuery({ scope: 'space', spaceId }), enabled: isCloud })
  const controls = useNewThreadControls({ preset: project?.default_model })

  const projectChats = useMemo(
    () => (sessions.data ?? []).filter((s) => s.space_id === spaceId && !s.archived),
    [sessions.data, spaceId],
  )

  const removeFromProject = useMutation({
    mutationFn: (sessionId: string) => moveSessionToSpace(sessionId, ''),
    onSuccess: (_updated, sessionId) => {
      invalidateSessionLists(queryClient, { session: sessionId })
      toast('Removed chat from project')
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not update chat', 'danger'),
  })

  const deleteChat = useMutation({
    mutationFn: (sessionId: string) => deleteSession(sessionId),
    onSuccess: () => {
      invalidateSessionLists(queryClient)
      toast('Deleted chat')
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not delete chat', 'danger'),
  })

  const handleStartChat = async (text: string, options: SendMessageOptions = {}) => {
    if (viewer) {
      toast('Viewers have read-only access to this project.', 'danger')
      return
    }
    if (!controls.runtimeAvailable) {
      toast(isCloud ? 'No cloud models are configured for your workspace.' : 'Connect an agent in Settings before starting a chat.', 'danger')
      return
    }
    if (controls.modelError) {
      toast(controls.modelError, 'danger')
      return
    }
    setCreating(true)
    setSpendCapError(null)
    try {
      await submitNewSession(
        {
          ...controls.sessionConfig(),
          space_id: spaceId,
        },
        text,
        options,
        (initialSessionPrompt) => {
          invalidateSessionLists(queryClient, { session: initialSessionPrompt.sessionId })
          void navigate({
            to: '/sessions/$sessionId',
            params: { sessionId: initialSessionPrompt.sessionId },
            state: { initialSessionPrompt },
          })
        },
      )
    } catch (error) {
      if (isSpendCapError(error)) {
        setSpendCapError((error as Error).message || 'Monthly spend cap reached.')
      }
      toast(`Couldn't start chat: ${(error as Error).message}`, 'danger')
      setCreating(false)
    }
  }

  if (detail.isPending && !project) {
    return (
      <div className="mx-auto w-full max-w-[780px] px-6 py-10">
        <SkeletonRows count={4} />
      </div>
    )
  }

  if (detail.isError && !project) {
    return (
      <EmptyState title="Project not found">
        <p className="text-[13px] text-ink-3">This project may have been deleted or you no longer have access.</p>
        <Button className="mt-3" variant="primary" onClick={() => void navigate({ to: '/new' })}>
          Back to New chat
        </Button>
      </EmptyState>
    )
  }

  if (!project || !shown) return null

  const canEdit = project.role === 'admin'
  const controlPlacement = isMobile ? 'below' : 'above'
  const tabs: { id: ProjectTab; label: string }[] = [
    { id: 'chats', label: 'Chats' },
    { id: 'files', label: 'Files' },
    { id: 'instructions', label: 'Instructions' },
    { id: 'memory', label: 'Memory' },
    ...(isCloud ? [{ id: 'apps' as const, label: 'Artifacts' }] : []),
    { id: 'settings', label: canEdit ? 'Settings' : 'Details' },
  ]

  return (
    <div className="flex h-full min-w-0">
      <FileDropScope className="flex h-full min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[840px] flex-1 flex-col gap-8 px-8 pt-10 pb-8 max-sm:gap-6 max-sm:px-4 max-sm:pt-6">
            <header className="flex items-start gap-4">
              <span className="grid size-12 shrink-0 place-items-center rounded-card bg-primary-soft text-primary-strong" aria-hidden>
                <Folder size={23} strokeWidth={1.65} />
              </span>
              <ProjectHeading project={shown} save={settings.save} onSources={() => setTab('settings')} />
              <Button
                variant="ghost"
                size="sm"
                className="size-10! shrink-0 px-0! aria-expanded:bg-primary-soft aria-expanded:text-primary-strong"
                aria-label={panel.label}
                aria-expanded={panel.overview}
                title={panel.label}
                onClick={panel.toggle}
              >
                <PanelRight size={16} />
              </Button>
            </header>

            <div>
              <CloudSpendBanner capError={spendCapError} onClearError={() => setSpendCapError(null)} />
              {viewer ? (
                <div className="rounded-card border border-border bg-surface px-4 py-3 text-center text-[13px] text-ink-3">
                  View-only access — viewers cannot start new chats in this project.
                </div>
              ) : (
                <ComposerCard
                  streaming={creating}
                  placeholder={`New chat in ${shown.name}…`}
                  planAvailable
                  goalControlVisible={false}
                  goalAvailable={false}
                  disabled={creating || !controls.runtimeAvailable}
                  trailingSlot={<AgentModelControls controls={controls} placement={controlPlacement} disabled={creating} />}
                  optionsSlot={controls.fastMode ? <FastModeOption {...controls.fastMode} disabled={creating} /> : null}
                  draftStorageKey={`jaz.project.draft.${spaceId}`}
                  clearTiming="never"
                  onSend={handleStartChat}
                />
              )}
            </div>

            <div className="flex flex-col gap-4">
              <div className="border-b border-ink/10">
                <div role="tablist" aria-label="Project sections" className="-mb-px flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {tabs.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === item.id}
                      onClick={() => setTab(item.id)}
                      className={`min-h-10 shrink-0 cursor-pointer border-b-2 px-3 text-[13px] font-medium transition-colors ${
                        tab === item.id ? 'border-primary text-ink' : 'border-transparent text-ink-3 hover:text-ink'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {tab === 'chats' ? (
                projectChats.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-ink-3">
                    No chats yet. Start one above or drag a chat here from the sidebar.
                  </p>
                ) : (
                  <ul className="divide-y divide-ink/8">
                    {projectChats.map((chat) => {
                      return (
                        <li key={chat.id} className="group flex min-h-12 items-center gap-2 px-2 transition-colors hover:bg-list-hover">
                          <Link
                            to="/sessions/$sessionId"
                            params={{ sessionId: chat.id }}
                            className="flex min-h-10 min-w-0 flex-1 items-center gap-3"
                          >
                            <RuntimeBadge session={chat} compact />
                            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">
                              {sessionLabel(chat)}
                            </span>
                            <StateMark session={chat} className="grid shrink-0 place-items-center" />
                            <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">
                              {formatRelativeDate(chat.updated_at)}
                            </span>
                          </Link>
                          {!viewer ? (
                            <>
                              <button
                                type="button"
                                title="Remove from project"
                                aria-label={`Remove ${sessionLabel(chat)} from project`}
                                onClick={() => removeFromProject.mutate(chat.id)}
                                className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-ink-3 opacity-0 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                              >
                                <FolderMinus size={13} />
                              </button>
                              <button
                                type="button"
                                title="Delete chat"
                                aria-label={`Delete ${sessionLabel(chat)}`}
                                onClick={() => deleteChat.mutate(chat.id)}
                                className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-ink-3 opacity-0 transition-colors hover:bg-surface-2 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                )
              ) : tab === 'files' ? (
                <ProjectFilesPanel projectId={spaceId} canEdit={!viewer} onOpenVideo={panel.setVideo} />
              ) : tab === 'instructions' ? (
                <ProjectDocumentPanel
                  key="instructions"
                  source={instructionSource('space', spaceId, 'agents')}
                  canEdit={canEdit}
                  description="Every chat in this project follows these instructions."
                  placeholder="Add standing rules, tone, formatting requirements, or domain context for chats in this project…"
                  savedToast="Saved project instructions"
                />
              ) : tab === 'memory' ? (
                <ProjectDocumentPanel
                  key="memory"
                  source={projectMemorySource(spaceId)}
                  canEdit={!viewer}
                  description="Every chat in this project keeps this in mind."
                  placeholder="Facts, decisions and context chats in this project should remember…"
                  savedToast="Saved project memory"
                />
              ) : tab === 'settings' ? (
                detail.data ? (
                  <ProjectSettingsPanel project={shown} save={settings.save} onDeleted={() => void navigate({ to: '/new' })} />
                ) : detail.error ? (
                  <p role="alert" className="text-[13px] text-danger">{detail.error.message}</p>
                ) : (
                  <SkeletonRows count={3} />
                )
              ) : (apps.data ?? []).length === 0 ? (
                <p className="py-6 text-center text-[13px] text-ink-3">
                  No apps shared in this project yet. Save an artifact or document as an app and share it with this project.
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {(apps.data ?? []).map((app) => (
                    <Link
                      key={app.id}
                      to="/apps/$appId"
                      params={{ appId: app.id }}
                      className="flex flex-col justify-between gap-2 rounded-card border border-border bg-surface p-3.5 transition-colors hover:border-primary/40"
                    >
                      <span className="truncate text-[13.5px] font-semibold text-ink">{app.title}</span>
                      {app.description ? <p className="line-clamp-2 text-[12px] text-ink-2">{app.description}</p> : null}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </FileDropScope>
      <ProjectPanelAside project={project} layout={panel} />
    </div>
  )
}
