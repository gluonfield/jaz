import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams } from '@tanstack/react-router'
import { History, LayoutDashboard, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import { type ComponentType, useState } from 'react'
import { AddToBoardModal, AppVersionsModal, RenameAppModal } from '@/components/apps/AppDialogs'
import { AppShareModal } from '@/components/apps/AppShareModal'
import type { MenuAction } from '@/components/ui/ActionMenu'
import { useToast } from '@/components/ui/toast'
import { appDeleteWarning, copyAppToThread, deleteApp, hasBundle, type JazApp } from '@/lib/api/apps'
import { clientRuntime } from '@/lib/clientRuntime'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'

type AppDialog = ComponentType<{ app: JazApp; onClose: () => void }>

// What can be done with an app or board wherever it is listed or open, and the
// dialogs those actions open. Render `dialog` where the hook is used.
export function useAppActions() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const openAppId = useParams({ strict: false }).appId
  const toast = useToast()
  const isViewer = useIsCloudViewer()
  const [dialog, setDialog] = useState<{ Dialog: AppDialog; app: JazApp } | null>(null)
  const fail = (error: Error) => toast(error.message, 'danger')

  const copy = useMutation({
    mutationFn: (app: JazApp) => copyAppToThread(app.id),
    onSuccess: ({ thread }) => {
      toast('Opened a copy in a new chat')
      if (!thread?.id) return
      if (clientRuntime.windowKind === 'main') void navigate({ to: '/sessions/$sessionId', params: { sessionId: thread.id } })
      else clientRuntime.openInMain?.(`/sessions/${thread.id}`)
    },
    onError: fail,
  })

  // Deleting the app on screen goes back to the library tab that listed it.
  const remove = useMutation({
    mutationFn: (app: JazApp) => deleteApp(app.id),
    onSuccess: (_, app) => {
      void queryClient.invalidateQueries({ queryKey: keys.appsRoot })
      toast(hasBundle(app) ? 'Deleted app' : 'Deleted board')
      if (app.id === openAppId) void navigate({ to: '/apps', search: hasBundle(app) ? {} : { tab: 'boards' } })
    },
    onError: fail,
  })

  const menu = (app: JazApp): MenuAction[] => {
    const editable = !isViewer && app.can_edit !== false
    const published = hasBundle(app)
    const open = (Dialog: AppDialog) => () => setDialog({ Dialog, app })
    return [
      ...(editable ? [{ label: 'Rename', icon: Pencil, onSelect: open(RenameAppModal) }] : []),
      ...(published && !isViewer ? [
        { label: 'Add to board', icon: LayoutDashboard, onSelect: open(AddToBoardModal) },
        { label: 'Edit a copy in a new chat', icon: MessageSquarePlus, onSelect: () => copy.mutate(app) },
      ] : []),
      ...(published && app.current_version > 1 ? [{ label: 'Version history', icon: History, onSelect: open(AppVersionsModal) }] : []),
      // A window of its own has nowhere to go once its app is gone.
      ...(editable && clientRuntime.windowKind === 'main' ? [{
        label: 'Delete',
        icon: Trash2,
        danger: true,
        onSelect: () => {
          if (window.confirm(appDeleteWarning(app))) remove.mutate(app)
        },
      }] : []),
    ]
  }

  return {
    menu,
    share: (app: JazApp) => setDialog({ Dialog: AppShareModal, app }),
    dialog: dialog ? <dialog.Dialog app={dialog.app} onClose={() => setDialog(null)} /> : null,
  }
}
