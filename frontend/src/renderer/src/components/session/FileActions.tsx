import { useQuery } from '@tanstack/react-query'
import { Copy, Download, FolderOpen } from 'lucide-react'
import { SaveAsAppMenu, type AppSource } from '@/components/apps/SaveAsApp'
import { ActionRow, MenuButton } from '@/components/ui/ActionMenu'
import { useToast } from '@/components/ui/toast'
import { apiBaseUrl } from '@/lib/api/client'
import { effectiveCloudRunId, sessionFileDownloadUrl } from '@/lib/api/sessions'
import { writeClipboard } from '@/lib/clipboard'

function useOpenFileFolder(sessionId: string, path: string, cloudRunId?: string) {
  const toast = useToast()
  const backendUrl = apiBaseUrl()
  const actions = globalThis.window?.jaz?.fileActions
  const canReveal = actions && !effectiveCloudRunId(sessionId, cloudRunId)
  const { data: available } = useQuery({
    queryKey: ['fileFolder', backendUrl, sessionId],
    queryFn: () => actions?.canReveal(backendUrl, sessionId) ?? Promise.resolve(false),
    enabled: Boolean(canReveal),
    staleTime: 60_000,
    retry: false,
  })
  return canReveal && available
    ? () => actions.reveal(backendUrl, sessionId, path).catch((error: Error) => toast(error.message, 'danger'))
    : undefined
}

export function CopyPathMenuRow({ path, onClose }: { path: string; onClose: () => void }) {
  const toast = useToast()
  return <ActionRow onClose={onClose} action={{ label: 'Copy path', icon: Copy, onSelect: async () => {
    if (await writeClipboard(path)) toast('Path copied')
    else toast('Could not copy path', 'danger')
  } }} />
}

// A file's "…" menu. A file that can be an app saves as one from it too.
export function FileActions({ sessionId, cloudRunId, path, beforeDownload, app }: {
  sessionId: string
  cloudRunId?: string
  path: string
  beforeDownload?: () => Promise<boolean>
  app?: AppSource
}) {
  const toast = useToast()
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  const reveal = useOpenFileFolder(sessionId, path, runId)
  const download = async () => {
    if (beforeDownload && !await beforeDownload()) return
    try {
      const href = await sessionFileDownloadUrl(sessionId, path, runId)
      const link = document.createElement('a')
      link.href = href
      link.download = ''
      link.click()
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not download file', 'danger')
    }
  }
  const rows = (close: () => void) => (
    <>
      <CopyPathMenuRow path={path} onClose={close} />
      {reveal ? <ActionRow onClose={close} action={{ label: 'Open folder', icon: FolderOpen, onSelect: () => void reveal() }} /> : null}
      <ActionRow onClose={close} action={{ label: 'Download file', icon: Download, onSelect: () => void download() }} />
    </>
  )
  return app
    ? <SaveAsAppMenu label="File actions" threadId={sessionId} source={app}>{rows}</SaveAsAppMenu>
    : <MenuButton label="File actions">{rows}</MenuButton>
}
