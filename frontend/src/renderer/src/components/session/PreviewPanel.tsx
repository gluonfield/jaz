import {
  ArrowLeft,
  ArrowRight,
  Globe,
  LoaderCircle,
  MessageCirclePlus,
  RotateCw,
  SquareStop,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { previewDisplayUrl, resolvePreviewSource } from '@/lib/api/preview'
import type { Attachment } from '@/lib/api/types'
import { clientRuntime } from '@/lib/clientRuntime'
import type { BrowserAnnotation } from '@/lib/messageContext'
import { isPreviewURL, resolveAddress, shouldProxyPreview } from '@shared/preview'
import {
  captureBrowserAnnotation,
  clearBrowserAnnotationCapture,
  isBrowserAnnotationCancelled,
} from './browserAnnotationCapture'
import { FindBar } from './FindBar'
import { SidePanelShell } from './SidePanelShell'
import {
  isPreviewWebviewPending,
  previewWebviewErrorMessage,
  type PreviewNavigationEvent,
  type PreviewWebviewElement,
} from './previewWebview'
import type { PreviewTarget } from '@/lib/browserSessions'
import type { SideBrowser } from '@/lib/sideBrowser'
import { BrowserMenu } from '@/components/browser/BrowserMenu'
import { BrowserAddressActions } from '@/components/browser/BrowserAddressActions'
import { BrowserPasskeyNotice, usePasskeyRecovery } from '@/components/browser/BrowserPasskeyNotice'
import { BrowserPasswordBanner } from '@/components/browser/BrowserPasswordBanner'
import { BrowserProfileImportDialog } from '@/components/browser/BrowserProfileImportDialog'
import { useBrowserPasswords } from '@/components/browser/useBrowserPasswords'
import { PREVIEW_PARTITION } from '@shared/preview'
import { usePreviewFindControls } from './usePreviewFindControls'

export const PREVIEW_PANEL_WIDTH = 800

export function PreviewPanel({
  visible = true,
  browserControl,
  target,
  reloads,
  onTargetChange,
  onPageClose,
  onOpenTab,
  observePopups,
  onPasskeyHandoff,
  onAddBrowserAnnotation,
  onUploadAttachment,
  onClose,
}: {
  visible?: boolean
  browserControl?: SideBrowser
  target: PreviewTarget
  reloads?: number
  onTargetChange: (target: PreviewTarget) => void
  onPageClose?: () => void
  onOpenTab?: (url: string) => void
  onPasskeyHandoff?: () => void
  observePopups?: (id: number) => (() => void) | undefined
  onAddBrowserAnnotation?: (annotation: BrowserAnnotation, screenshot?: Attachment) => void
  onUploadAttachment?: (file: File) => Promise<Attachment>
  onClose?: () => void
}) {
  const webviewRef = useRef<PreviewWebviewElement | null>(null)
  const cursorLayer = useRef<HTMLDivElement | null>(null)
  const readyRef = useRef<PreviewWebviewElement | null>(null)
  const targetRef = useRef(target)
  const latestRequest = useRef(0)
  // Targets the webview reported for the page it is showing; every other target asks it to navigate.
  const [reports] = useState(() => new WeakSet<PreviewTarget>())
  const canUseWebview = clientRuntime.capabilities.previewWebview
  const [webview, setWebview] = useState<PreviewWebviewElement | null>(null)
  const [draft, setDraft] = useState(target.displayUrl)
  const [request, setRequest] = useState({ source: isPreviewURL(target.sourceUrl) ? target.sourceUrl : '' })
  const resolvedSourceUrl = reports.has(target) ? target.sourceUrl : request.source
  const [readyWebview, setReadyWebview] = useState<PreviewWebviewElement | null>(null)
  const webviewReady = webview !== null && readyWebview === webview
  const [iframeKey, setIframeKey] = useState(0)
  const [loading, setLoading] = useState(false)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [annotating, setAnnotating] = useState(false)
  const [error, setError] = useState('')
  const [importMode, setImportMode] = useState<'all' | 'cookies' | null>(null)
  useEffect(() => {
    if (!visible || !webview || !annotating) return
    return () => {
      void clearBrowserAnnotationCapture(webview)
    }
  }, [visible, webview, annotating])
  useEffect(() => {
    if (!browserControl || !webview || !webviewReady || !cursorLayer.current) {
      return
    }
    return browserControl.attach(webview, cursorLayer.current)
  }, [browserControl, webview, webviewReady])
  const find = usePreviewFindControls({
    visible,
    webview,
    webviewReady,
    canUseWebview,
    onError: setError,
  })

  useEffect(() => {
    targetRef.current = target
    setDraft(target.displayUrl)
    setError('')
    if (!canUseWebview) {
      setLoading(Boolean(target.sourceUrl))
      setCanGoBack(false)
      setCanGoForward(false)
    }
  }, [canUseWebview, target])

  useEffect(() => {
    if (reports.has(target)) return
    const id = ++latestRequest.current
    const direct = isPreviewURL(target.sourceUrl) && !shouldProxyPreview(target.sourceUrl)
    setRequest({ source: direct ? target.sourceUrl : '' })
    if (direct || !target.sourceUrl) return
    void resolvePreviewSource(target.sourceUrl)
      .then((source) => {
        if (id === latestRequest.current) setRequest({ source })
      })
      .catch((err: Error) => {
        if (id === latestRequest.current) {
          setLoading(false)
          setReadyWebview(null)
          setError(err.message || 'Preview failed to load.')
        }
      })
  }, [reports, target])

  const bindWebview = useCallback((element: Element | null) => {
    // React omits this Electron boolean JSX attribute; set it before the guest loads.
    element?.setAttribute('allowpopups', '')
    const next = element as PreviewWebviewElement | null
    webviewRef.current = next
    setWebview(next)
  }, [])

  useEffect(() => {
    if (!webview) return
    const report = (patch: Partial<PreviewTarget>) => {
      targetRef.current = { ...targetRef.current, ...patch }
      reports.add(targetRef.current)
      onTargetChange(targetRef.current)
    }
    const sync = (event?: PreviewNavigationEvent) => {
      if (event?.isMainFrame === false) {
        return
      }
      let next = event?.url || event?.validatedURL || webview.src
      if (readyRef.current === webview) {
        try {
          next = event?.url || event?.validatedURL || webview.getURL() || webview.src
          setCanGoBack(webview.canGoBack())
          setCanGoForward(webview.canGoForward())
        } catch (err) {
          readyRef.current = null
          setReadyWebview(null)
          setCanGoBack(false)
          setCanGoForward(false)
          if (!isPreviewWebviewPending(err)) setError(previewWebviewErrorMessage(err))
        }
      }
      if (next) {
        const display = previewDisplayUrl(next) ?? next
        setDraft(display)
        const title = readyRef.current === webview ? webview.getTitle() : undefined
        if (display !== targetRef.current.displayUrl || next !== targetRef.current.sourceUrl || title !== targetRef.current.title) {
          report({ displayUrl: display, sourceUrl: next, title })
        }
      }
    }
    const ready = () => {
      readyRef.current = webview
      setReadyWebview(webview)
      sync()
    }
    const start = () => {
      setLoading(true)
      setError('')
    }
    const favicon = (event: Event) => {
      const icons = (event as Event & { favicons: string[] }).favicons
      report({ favicon: icons.find((url) => /^(https?:\/\/|data:image\/)/i.test(url)) })
    }
    const navigate = (event: PreviewNavigationEvent) => {
      if (event.isMainFrame && !event.isInPlace && targetRef.current.favicon) {
        report({ favicon: undefined })
      }
    }
    const stop = () => {
      setLoading(false)
      sync()
    }
    const fail = (event: PreviewNavigationEvent) => {
      setLoading(false)
      if (event.errorCode === -3 || event.isMainFrame === false) return
      setError(event.errorDescription || 'Preview failed to load.')
      sync(event)
    }
    if (onPageClose) webview.addEventListener('close', onPageClose)
    webview.addEventListener('did-start-loading', start)
    webview.addEventListener('did-start-navigation', navigate as EventListener)
    webview.addEventListener('page-favicon-updated', favicon)
    webview.addEventListener('did-stop-loading', stop)
    webview.addEventListener('did-navigate', sync as EventListener)
    webview.addEventListener('did-navigate-in-page', sync as EventListener)
    webview.addEventListener('did-fail-load', fail as EventListener)
    webview.addEventListener('dom-ready', ready)
    webview.addEventListener('page-title-updated', sync)
    if (readyRef.current === webview) {
      sync()
    }
    return () => {
      if (onPageClose) webview.removeEventListener('close', onPageClose)
      webview.removeEventListener('did-start-loading', start)
      webview.removeEventListener('did-start-navigation', navigate as EventListener)
      webview.removeEventListener('page-favicon-updated', favicon)
      webview.removeEventListener('did-stop-loading', stop)
      webview.removeEventListener('did-navigate', sync as EventListener)
      webview.removeEventListener('did-navigate-in-page', sync as EventListener)
      webview.removeEventListener('did-fail-load', fail as EventListener)
      webview.removeEventListener('dom-ready', ready)
      webview.removeEventListener('page-title-updated', sync)
    }
  }, [onPageClose, onTargetChange, reports, webview])

  useEffect(() => {
    if (!webview || !request.source) {
      return
    }
    const current = readyRef.current === webview ? webview.getURL() : webview.src
    if (current !== request.source) {
      webview.src = request.source
    }
  }, [request, webview])

  const openDraft = () => {
    const url = resolveAddress(draft)?.url
    if (!url) {
      return
    }
    setError('')
    targetRef.current = { displayUrl: url, sourceUrl: url }
    onTargetChange(targetRef.current)
  }

  const runWhenReady = (action: (webview: PreviewWebviewElement) => void) => {
    const webview = webviewRef.current
    if (!webview || !webviewReady) return
    try {
      action(webview)
    } catch (err) {
      readyRef.current = null
      setReadyWebview(null)
      setCanGoBack(false)
      setCanGoForward(false)
      if (!isPreviewWebviewPending(err)) setError(previewWebviewErrorMessage(err))
    }
  }

  const annotate = async () => {
    const webview = webviewRef.current
    if (!webview || !webviewReady || annotating || !onAddBrowserAnnotation) return
    setAnnotating(true)
    setError('')
    try {
      const capture = await captureBrowserAnnotation(webview, onUploadAttachment)
      if (capture) onAddBrowserAnnotation(capture.annotation, capture.screenshot)
    } catch (err) {
      if (!isBrowserAnnotationCancelled(err)) setError(previewWebviewErrorMessage(err))
    } finally {
      setAnnotating(false)
      await clearBrowserAnnotationCapture(webview)
    }
  }

  const stopAnnotation = async () => {
    const webview = webviewRef.current
    if (!webview || !annotating) return
    await clearBrowserAnnotationCapture(webview)
  }

  const reload = () => {
    if (canUseWebview) {
      runWhenReady((view) => view.reload())
      return
    }
    setLoading(Boolean(resolvedSourceUrl))
    setIframeKey((key) => key + 1)
  }
  const requestReload = useEffectEvent(reload)
  const handledReloads = useRef(reloads)
  useEffect(() => {
    if (reloads === handledReloads.current) return
    handledReloads.current = reloads
    requestReload()
  }, [reloads])

  const canAnnotate = canUseWebview && !!onAddBrowserAnnotation
  const webContentsId = webviewReady && webview ? webview.getWebContentsId() : null
  const browserPasswords = useBrowserPasswords(webContentsId)
  const recovery = usePasskeyRecovery(webContentsId, resolvedSourceUrl, target.title, onPasskeyHandoff)
  const resume = () => {
    const url = recovery.restart
    setImportMode(null)
    recovery.dismiss()
    if (!url || url === resolvedSourceUrl) reload()
    else onTargetChange({ displayUrl: url, sourceUrl: url })
  }
  useEffect(() => {
    if (webContentsId !== null) return observePopups?.(webContentsId)
  }, [observePopups, webContentsId])
  useEffect(() => {
    if (webContentsId === null || !onOpenTab) return
    return window.jaz?.onBrowserNewTab(webContentsId, onOpenTab)
  }, [webContentsId, onOpenTab])

  return (
    <SidePanelShell className={visible ? 'pointer-events-auto' : 'pointer-events-none'} onKeyDownCapture={find.handleKeyDownCapture}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          openDraft()
        }}
        className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border px-1.5 pointer-coarse:h-12"
      >
        <IconButton
          size="sm" className="pointer-coarse:size-10"
          aria-label="Back"
          title="Back"
          disabled={!webviewReady || !canGoBack}
          onClick={() => runWhenReady((view) => view.goBack())}
        >
          <ArrowLeft size={14} />
        </IconButton>
        <IconButton
          size="sm" className="pointer-coarse:size-10"
          aria-label="Forward"
          title="Forward"
          disabled={!webviewReady || !canGoForward}
          onClick={() => runWhenReady((view) => view.goForward())}
        >
          <ArrowRight size={14} />
        </IconButton>
        <IconButton
          size="sm" className="pointer-coarse:size-10"
          aria-label="Reload preview"
          title="Reload"
          disabled={!resolvedSourceUrl || (canUseWebview && !webviewReady)}
          onClick={reload}
        >
          {loading ? <LoaderCircle size={14} className="animate-spin" /> : <RotateCw size={14} />}
        </IconButton>
        <div className="group/address flex min-w-0 flex-1 items-center gap-1.5 h-6 rounded-md bg-bg/60 px-2 pointer-coarse:h-8 ring-1 ring-border/70">
          <Globe size={13} className="shrink-0 text-ink-3" aria-hidden />
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Website URL or file path"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-ink outline-none placeholder:text-ink-3"
          />
          {resolvedSourceUrl ? <BrowserAddressActions url={resolvedSourceUrl} onPasskey={recovery.open} visible={visible} /> : null}
        </div>
        <IconButton
          aria-label={annotating ? 'Stop annotation' : 'Annotate preview'}
          title={annotating ? 'Stop annotation' : 'Annotate'}
          disabled={!resolvedSourceUrl || !webviewReady || !canAnnotate}
          onClick={() => (annotating ? void stopAnnotation() : void annotate())}
          size="sm"
          className={`pointer-coarse:size-10 ${annotating ? 'bg-primary/15 text-primary! hover:bg-primary/20' : 'text-ink-2'}`}
        >
          {annotating ? <SquareStop size={14} /> : <MessageCirclePlus size={15} />}
        </IconButton>
        <BrowserMenu
          webContentsId={webContentsId}
          visible={visible}
          passwords={browserPasswords}
          onOpenImport={() => setImportMode('all')}
        />
        {onClose ? <button
          type="button"
          aria-label="Hide side panel"
          onClick={onClose}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-full pointer-coarse:size-10 text-ink-3 transition-[background-color,color,transform] duration-150 hover:bg-surface-2 hover:text-ink active:scale-[0.96]"
        >
          <X size={15} />
        </button> : null}
      </form>
      <BrowserPasswordBanner passwords={browserPasswords} visible={visible} />
      {recovery.restart ? (
        <BrowserPasskeyNotice restart={recovery.restart} onAction={() => setImportMode('cookies')} onDismiss={recovery.dismiss} />
      ) : recovery.offer && recovery.open ? (
        <BrowserPasskeyNotice onAction={recovery.open} onDismiss={recovery.dismiss} />
      ) : null}
      {error ? (
        <p className="shrink-0 border-b border-border px-3 py-2 text-[12px] text-danger">{error}</p>
      ) : null}
      <div className="relative min-h-0 flex-1 bg-bg">
        <div ref={cursorLayer} hidden={!visible} aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 overflow-hidden" />
        <FindBar find={find} />
        {resolvedSourceUrl && canUseWebview ? (
          <webview
            ref={bindWebview}
            partition={PREVIEW_PARTITION}
            className="h-full w-full bg-bg"
          />
        ) : resolvedSourceUrl ? (
          <iframe
            key={iframeKey}
            src={resolvedSourceUrl}
            title="Preview"
            sandbox="allow-downloads allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts"
            referrerPolicy="no-referrer"
            onLoad={() => {
              setLoading(false)
            }}
            className="h-full w-full border-0 bg-bg"
          />
        ) : (
          <div className="flex h-full items-center justify-center px-8 text-center text-[13px] text-ink-3">
            No preview selected.
          </div>
        )}
      </div>
      {importMode && visible && window.jaz?.browserProfiles ? (
        <BrowserProfileImportDialog
          api={window.jaz.browserProfiles}
          onContinue={importMode === 'cookies' ? resume : undefined}
          onClose={() => setImportMode(null)}
        />
      ) : null}
    </SidePanelShell>
  )
}
