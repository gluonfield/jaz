import { useMutation, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { FolderOpen } from 'lucide-react'
import { useState } from 'react'
import { FoldersEditor, RunCommandsRow } from '@/components/settings/ConnectedMachinesEditors'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { machineBridgeMutation, machineBridgeQuery, type MachineBridgeScope, type MachineBridgeShareConfig } from '@/lib/api/machineBridge'
import { clientRuntime } from '@/lib/clientRuntime'
import { isCloudViewerRole, useCloudCatalogScope, useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'

export function FolderAccessCard() {
  const cloud = useCloudSession()
  const scope = useCloudCatalogScope()
  const cloudOnly = useIsCloudOnly()
  const desktop = cloud.active && !cloudOnly && clientRuntime.capabilities.localBackend
  const viewer = isCloudViewerRole(cloud.user?.role)
  return (
    <section aria-label="Folder access" className="not-prose my-3 flex max-w-md flex-wrap items-center gap-3 rounded-card border border-border bg-bg p-3.5 text-[13px] leading-5 text-ink">
      <FolderOpen size={18} aria-hidden />
      <div className="min-w-0 flex-1 basis-44">
        <div className="font-medium">Folder access</div>
        {viewer ? <p className="text-ink-2">Viewers can’t grant folder access.</p> : !desktop ? (
          <p className="text-ink-2">Open this chat in Jaz Desktop on the computer with the folder.</p>
        ) : <p className="text-ink-2">Choose what this computer shares with Cloud.</p>}
      </div>
      {desktop && !viewer && <AccessReview key={scope.account} scope={scope} />}
    </section>
  )
}

export function AccessReview({ scope }: { scope: MachineBridgeScope }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<{ revision: string; config: MachineBridgeShareConfig }>()
  const bridge = useQuery({ ...machineBridgeQuery(scope), enabled: open })
  const save = useMutation(machineBridgeMutation(scope))
  const status = bridge.data
  const config = draft?.config ?? status?.config
  const stale = !!draft && draft.revision !== status?.revision
  const edit = (next: MachineBridgeShareConfig) => {
    if (status?.revision) setDraft({ revision: status.revision, config: next })
  }
  const close = () => {
    setOpen(false)
    setDraft(undefined)
  }
  const content = () => {
    if (bridge.isPending) return <p role="status">Checking this computer…</p>
    if (bridge.isError || !status?.connected || !config?.enabled) {
      return (
        <p className="text-sm">This computer isn’t connected. Check{' '}
          <Link to="." search={(prev) => ({ ...prev, settings: 'machines' })} onClick={close} className="underline">Connected Machines</Link>.
        </p>
      )
    }
    if (!status.revision) return <p role="alert">Update Jaz Desktop or use Settings → Connected Machines.</p>
    if (stale && !save.isPending) return <p role="alert">Sharing changed elsewhere. Reopen to review the current folders.</p>
    return (
      <div className="text-[13px] text-ink">
        <p className="mb-2 font-medium">{config.display_name || 'This computer'}</p>
        <FoldersEditor grants={config.grants} missingPaths={status.missing_folders} disabled={save.isPending}
          pickDirectory={clientRuntime.pickDirectory} onChange={(grants) => edit({ ...config, grants })} />
        <RunCommandsRow machine="this machine" checked={config.allow_exec} disabled={save.isPending}
          onChange={(allow_exec) => edit({ ...config, allow_exec })} />
        <p className="px-3 text-ink-2">Commands need a writable folder. Turning this on allows commands in all writable shared folders.</p>
        {save.isError && <p role="alert" className="mt-2 text-danger">{save.error.message}</p>}
      </div>
    )
  }
  return (
    <>
      <Button variant="soft" onClick={() => { save.reset(); setOpen(true) }}>
        {save.isSuccess ? 'Access updated' : 'Review access'}
      </Button>
      {open && (
        <Modal open title="Folder access" onClose={() => { if (!save.isPending) close() }}
          description="These permissions apply to all Cloud threads in this workspace until you change them in Connected Machines."
          footer={
            <>
              <Button disabled={save.isPending} onClick={close}>Cancel</Button>
              <Button variant="primary" disabled={!draft || stale || save.isPending || !status?.connected || bridge.isError}
                onClick={() => draft && save.mutate({ ...draft.config, expected_revision: draft.revision }, { onSuccess: close })}>
                {save.isPending ? 'Saving…' : 'Save access'}
              </Button>
            </>
          }>
          {content()}
        </Modal>
      )}
    </>
  )
}
