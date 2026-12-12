import { Cloud, Laptop, LoaderCircle, Plus, Server, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { RemoteServerForm } from '@/components/connection/RemoteServerForm'
import { HorizonBelow, HorizonStatus, bootEntrance, useHorizonUp } from '@/components/launch/Horizon'
import { useKnownBackends } from '@/lib/backends'
import { clientRuntime } from '@/lib/clientRuntime'
import {
  connectionPreference,
  connectRemote,
  currentConnection,
  type ConnectionStatus,
  forgetBackend,
  startCloudSignIn,
  startLocal,
  useConnection,
} from '@/lib/connection'
import { describeBackend, localBackendLabel, sameBackend } from '@/lib/connectionDisplay'
import { devPreview } from '@/lib/devPreview'
import { localDeviceLabel } from '@/lib/deviceLabel'

const EASE = [0.22, 1, 0.36, 1] as const

const launchPreview = devPreview('launch')
const previewStatus: ConnectionStatus | null =
  launchPreview === null ? null : launchPreview === 'welcome' ? 'disconnected' : 'checking'

const stagger = {
  hidden: {},
  show: { transition: { staggerChildren: 0.08, delayChildren: 0.12 } },
}

const rise = {
  hidden: { opacity: 0, y: 14, filter: 'blur(6px)' },
  show: { opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.5, ease: EASE } },
}

const swap = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -8 },
  transition: { duration: 0.2, ease: 'easeOut' as const },
}

type SsoTarget = { url: string; label: string; oidcLoginUrl: string }

export function ReconnectingBanner({ show }: { show: boolean }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[60px] z-50 flex justify-center">
      <AnimatePresence>
        {show && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="flex items-center gap-2 rounded-full bg-surface-2 px-3 py-1.5 text-[12px] text-ink-2 ring-1 ring-border"
          >
            <LoaderCircle size={12} className="animate-spin" />
            Reconnecting to backend…
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

type LaunchScreenProps = { manual?: false; onClose?: never } | { manual: true; onClose: () => void }

export function LaunchScreen({ manual = false, onClose }: LaunchScreenProps = {}) {
  const { status: liveStatus, error, url: currentUrl, auth: currentAuth, oidcLoginUrl: currentOidcUrl } = useConnection()
  const status = previewStatus ?? liveStatus
  const staged = useHorizonUp()
  const [mode, setMode] = useState<'options' | 'remote' | 'sso'>('options')
  const [ssoTarget, setSsoTarget] = useState<SsoTarget | null>(null)
  const [awaitingBrowserSso, setAwaitingBrowserSso] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const backends = useKnownBackends()
  const deviceLabel = localDeviceLabel()
  const current = describeBackend(currentUrl)
  const canStartLocal = clientRuntime.capabilities.localBackend
  const [url, setUrl] = useState(canStartLocal ? clientRuntime.cloudUrl : '')
  const cloudOnly = !canStartLocal
  const visibleBackends = cloudOnly ? backends.filter((backend) => !describeBackend(backend.url).local) : backends
  const managedCloud = visibleBackends.find((backend) => backend.managed || backend.mode === 'cloud')

  const run = async (target: string, action: () => Promise<string | null>, closeOnSuccess = true) => {
    setBusy(target)
    setActionError(null)
    try {
      const err = await action()
      if (err) {
        setActionError(err)
      } else if (closeOnSuccess && currentConnection().status === 'connected') {
        onClose?.()
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not open the connection')
    } finally {
      setBusy(null)
    }
  }

  const onStartLocal = () => run('local', startLocal)

  const connectTo = (target: string) =>
    run(target, async () => {
      const err = await connectRemote(target)
      if (!err) return null
      const next = currentConnection()
      if (next.auth === 'oidc' && sameBackend(next.url, target)) {
        setSsoTarget({
          url: next.url,
          label: describeBackend(next.url).title,
          oidcLoginUrl: next.oidcLoginUrl || '/v1/auth/login',
        })
        setMode('sso')
        setAwaitingBrowserSso(false)
        return null
      }
      return err
    })

  const launchSso = (target: SsoTarget) =>
    run(
      `sso:${target.url}`,
      async () => {
        const err = await startCloudSignIn(target.url, target.oidcLoginUrl)
        if (err) return err
        if (clientRuntime.kind === 'electron') {
          setSsoTarget(target)
          setMode('sso')
          setAwaitingBrowserSso(true)
        }
        return null
      },
      false,
    )

  const isCurrent = (target: string) => manual && sameBackend(currentUrl, target)

  const checkingCopy =
    connectionPreference()?.mode === 'remote' || cloudOnly
      ? 'Connecting to Jaz Cloud…'
      : connectionPreference()?.mode === 'local' && canStartLocal
        ? `Starting jaz on ${deviceLabel}…`
        : 'Connecting to backend…'

  const reconnectHint = canStartLocal
    ? 'Start one here or connect to Jaz Cloud.'
    : 'Sign in to connect to your Jaz Cloud workspace.'

  const ssoPromptNeeded = cloudOnly && currentAuth === 'oidc' && error === 'Sign in to connect to this server'
  const visibleError = ssoPromptNeeded ? null : error

  const heading = manual
    ? canStartLocal
      ? 'Switch workspace'
      : 'Connect to Jaz Cloud'
    : visibleError
      ? cloudOnly
        ? 'Sign in to Jaz Cloud'
        : 'Reconnect to jaz'
      : cloudOnly
        ? 'Welcome to Jaz Cloud'
        : 'Welcome to jaz'

  const discoveredSso: SsoTarget | null =
    !manual && currentAuth === 'oidc' && currentUrl && status === 'disconnected'
      ? {
          url: currentUrl,
          label: describeBackend(currentUrl).title,
          oidcLoginUrl: currentOidcUrl || '/v1/auth/login',
        }
      : null

  const activeSso =
    ssoTarget ??
    discoveredSso ??
    (cloudOnly && (clientRuntime.cloudUrl || managedCloud)
      ? {
          url: clientRuntime.cloudUrl || managedCloud!.url,
          label: managedCloud?.label || describeBackend(clientRuntime.cloudUrl).title,
          oidcLoginUrl: managedCloud?.oidcLoginUrl || currentOidcUrl || '/v1/auth/login',
        }
      : null)

  const signInBusyLabel = clientRuntime.kind === 'web' ? 'Signing in…' : 'Opening browser…'

  const picker = canStartLocal && mode === 'options' && (manual || visibleBackends.length > 0)
  if (status === 'checking' && !manual && !staged && !bootEntrance) return <HorizonStatus>{checkingCopy}</HorizonStatus>

  return (
    <div className="relative h-full">
      <div className="titlebar-drag night relative h-[52px]">
        {manual && onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="absolute right-3 top-3 z-30 grid size-7 cursor-pointer place-items-center rounded-full text-ink-2 transition-colors duration-150 [-webkit-app-region:no-drag] hover:bg-surface-2 hover:text-ink"
          >
            <X size={16} />
          </button>
        ) : null}
      </div>
      <HorizonBelow wide={picker}>
        <h1 className="sr-only">{heading}</h1>
        <AnimatePresence mode="wait" initial={false}>
          {status === 'checking' ? (
            <motion.p
              key="checking"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { duration: 0.4, delay: 1 } }}
              exit={{ opacity: 0, transition: { duration: 0.15 } }}
              role="status"
              className="mt-[9vh] text-[14px] text-ink-2"
            >
              {checkingCopy}
            </motion.p>
          ) : (
            <motion.div key="options" variants={stagger} initial="hidden" animate="show" className="mt-[clamp(12px,7vh,88px)] flex w-full flex-col items-center">
              <motion.p variants={rise} className="text-pretty text-center text-[13px] text-ink-2">
                {picker && !visibleError ? (
                  manual ? 'Switch workspace' : 'Choose a workspace'
                ) : manual ? (
                  <>
                    Currently on <span className="text-ink">{current.title}</span>.{' '}
                    {canStartLocal ? 'Run jaz locally or switch to a cloud workspace.' : 'Switch to another cloud server.'}
                  </>
                ) : visibleError ? (
                  <>
                    <span>{visibleError}</span>
                    <span className="mt-1 block text-ink-3">{reconnectHint}</span>
                  </>
                ) : cloudOnly && activeSso ? (
                  <>
                    Sign in to open <span className="text-ink">{activeSso.label}</span>.
                  </>
                ) : (
                  "Agents that code, remember you, and keep working while you're away."
                )}
              </motion.p>

              <motion.div variants={rise} className="mt-5 w-full">
                <AnimatePresence mode="wait" initial={false}>
                  {mode === 'sso' && activeSso ? (
                    <motion.div
                      key="sso"
                      {...swap}
                      className="flex flex-col gap-2.5 rounded-[16px] bg-surface/90 p-3.5 shadow-[0_8px_30px_rgba(0,0,0,0.10)] backdrop-blur-[2px]"
                    >
                      <div className="flex items-center justify-between gap-2 px-0.5">
                        <span className="min-w-0 truncate text-[13px] font-medium text-ink">{activeSso.label}</span>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary">
                          <Cloud size={11} />
                          Cloud
                        </span>
                      </div>
                      <ChoiceButton
                        primary
                        label="Sign in"
                        busyLabel={signInBusyLabel}
                        busy={busy === `sso:${activeSso.url}`}
                        disabled={busy !== null}
                        onClick={() => launchSso(activeSso)}
                      />
                      {awaitingBrowserSso ? (
                        <p className="px-0.5 text-center text-[11.5px] text-ink-3">
                          Complete sign-in in your browser — Jaz will connect automatically.
                        </p>
                      ) : null}
                      <div className="flex items-center justify-between px-0.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setMode('options')
                            setAwaitingBrowserSso(false)
                            setActionError(null)
                          }}
                          className="cursor-pointer text-[12px] text-ink-3 transition-colors duration-150 hover:text-ink"
                        >
                          Back
                        </button>
                      </div>
                    </motion.div>
                  ) : mode === 'options' ? (
                    <motion.div
                      key="opts"
                      {...swap}
                      className={picker ? 'flex flex-wrap items-center justify-center gap-3' : 'flex flex-col gap-2'}
                    >
                      {cloudOnly && activeSso && !isCurrent(activeSso.url) ? (
                        <ChoiceButton
                          primary
                          label="Sign in"
                          busyLabel={signInBusyLabel}
                          busy={busy === `sso:${activeSso.url}`}
                          disabled={busy !== null}
                          onClick={() => launchSso(activeSso)}
                        />
                      ) : null}
                      {picker ? (
                        <BackendChoice
                          label={localBackendLabel()}
                          kind="local"
                          busy={busy === 'local'}
                          connected={manual && current.local}
                          disabled={busy !== null}
                          onConnect={onStartLocal}
                        />
                      ) : canStartLocal ? (
                        <ChoiceButton
                          primary
                          label={`Run on ${deviceLabel}`}
                          busyLabel="Starting backend…"
                          busy={busy === 'local'}
                          kind="local"
                          disabled={busy !== null}
                          onClick={onStartLocal}
                        />
                      ) : null}
                      {visibleBackends
                        .filter((backend) => !(cloudOnly && activeSso && !isCurrent(activeSso.url) && sameBackend(backend.url, activeSso.url)))
                        .map((backend) => (
                          <BackendChoice
                            key={backend.url}
                            label={backend.label}
                            busy={busy === backend.url || busy === `sso:${backend.url}`}
                            connected={isCurrent(backend.url)}
                            kind={backend.mode === 'cloud' || backend.auth === 'oidc' ? 'cloud' : 'server'}
                            disabled={busy !== null}
                            onConnect={() => connectTo(backend.url)}
                            onForget={backend.managed ? undefined : () => forgetBackend(backend.url)}
                          />
                        ))}
                      {picker ? (
                        <button
                          type="button"
                          aria-label="Connect to Jaz Cloud"
                          title="Connect to Jaz Cloud"
                          disabled={busy !== null}
                          onClick={() => setMode('remote')}
                          className="grid size-10 place-items-center rounded-full border border-white/20 text-ink-2 transition-colors enabled:cursor-pointer enabled:hover:bg-white/10 enabled:hover:text-ink disabled:opacity-50"
                        >
                          <Plus size={18} />
                        </button>
                      ) : cloudOnly && (activeSso || visibleBackends.length > 0) ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => setMode('remote')}
                          className="mt-1 cursor-pointer text-center text-[12px] text-ink-3 transition-colors duration-150 hover:text-ink disabled:opacity-50"
                        >
                          Use another server address
                        </button>
                      ) : (
                        <ChoiceButton
                          primary={cloudOnly}
                          kind="cloud"
                          label="Connect to Jaz Cloud"
                          disabled={busy !== null}
                          onClick={() => setMode('remote')}
                        />
                      )}
                    </motion.div>
                  ) : (
                    <motion.div
                      key="remote"
                      {...swap}
                      className="rounded-[16px] bg-surface/90 p-3 shadow-[0_8px_30px_rgba(0,0,0,0.10)] backdrop-blur-[2px]"
                    >
                      <RemoteServerForm
                        value={url}
                        onChange={setUrl}
                        onSubmit={connectTo}
                        onBack={() => {
                          setMode('options')
                          setActionError(null)
                        }}
                        busy={busy !== null}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>

              <AnimatePresence>
                {actionError && (
                  <motion.p
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="mt-4 max-w-[320px] text-pretty text-center text-[12px] text-danger"
                  >
                    {actionError}
                  </motion.p>
                )}
              </AnimatePresence>
            </motion.div>
          )}
        </AnimatePresence>
      </HorizonBelow>
    </div>
  )
}

function ChoiceButton({
  label,
  busyLabel,
  busy = false,
  primary = false,
  kind,
  disabled,
  onClick,
}: {
  label: string
  busyLabel?: string
  busy?: boolean
  primary?: boolean
  kind?: 'local' | 'cloud'
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <motion.button
      type="button"
      disabled={disabled}
      onClick={onClick}
      whileTap={disabled ? undefined : { scale: 0.97 }}
      className={`flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full text-[14px] font-medium transition-colors duration-150 disabled:cursor-default disabled:opacity-60 ${
        primary
          ? 'bg-primary text-on-primary shadow-[0_8px_24px_rgba(0,0,0,0.14)] enabled:hover:bg-primary-strong'
          : 'bg-surface/90 text-ink shadow-[0_6px_20px_rgba(0,0,0,0.08)] backdrop-blur-[2px] enabled:hover:bg-surface'
      }`}
    >
      {busy ? (
        <LoaderCircle size={15} className="animate-spin" />
      ) : kind === 'local' ? (
        <Laptop size={14} className="shrink-0 opacity-80" />
      ) : kind === 'cloud' ? (
        <Cloud size={14} className="shrink-0 opacity-80" />
      ) : null}
      {busy && busyLabel ? busyLabel : label}
    </motion.button>
  )
}

function BackendChoice({
  label,
  busy,
  connected,
  kind,
  disabled,
  onConnect,
  onForget,
}: {
  label: string
  busy: boolean
  connected: boolean
  kind: 'local' | 'cloud' | 'server'
  disabled: boolean
  onConnect: () => void
  onForget?: () => void
}) {
  const Icon = { local: Laptop, cloud: Cloud, server: Server }[kind]
  const detail = { local: 'Run locally', cloud: 'Jaz Cloud', server: 'Server' }[kind]
  return (
    <div className="group/backend relative min-w-0">
      <motion.button
        type="button"
        disabled={disabled}
        aria-current={connected || undefined}
        onClick={onConnect}
        whileTap={disabled ? undefined : { scale: 0.97 }}
        className="flex max-w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors enabled:hover:bg-white/10 disabled:cursor-default disabled:opacity-60"
      >
        <span className={`grid size-9 shrink-0 place-items-center rounded-[10px] ${kind === 'local' ? 'bg-[#7686ae]' : 'bg-[#615bd5]'}`}>
          {busy ? <LoaderCircle size={18} className="animate-spin" /> : <Icon size={20} />}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="max-w-[min(48vw,220px)] truncate text-[15px] font-medium text-ink">{label}</span>
          <span className="text-[12px] text-ink-2">{busy ? 'Connecting…' : connected ? 'Current' : detail}</span>
        </span>
      </motion.button>
      {onForget && !connected ? (
        <button
          type="button"
          aria-label={`Forget ${label}`}
          title="Forget this server"
          disabled={disabled}
          onClick={onForget}
          className="absolute -right-2 -top-2 grid size-6 cursor-pointer place-items-center rounded-full bg-surface-2 text-ink-2 opacity-0 transition-opacity group-hover/backend:opacity-100 hover:text-ink focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <X size={13} />
        </button>
      ) : null}
    </div>
  )
}
