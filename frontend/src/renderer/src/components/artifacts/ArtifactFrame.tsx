import { LoaderCircle } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildArtifactDocument, buildHTMLFileDocument, forwardCanvasWheel } from '@/lib/artifactDocument'
import { ARTIFACT_START_HEIGHT, artifactErrorForDisplay, artifactSourceKey, canOpenFrameLink, createHeightThrottle, isWebLink, type AgentState, type ArtifactInput, type HTMLFile, type ResolvedAsset } from '@/lib/artifacts'
import { useArtifactThemeCSS } from '@/lib/hooks/useArtifactThemeCSS'
import { SandboxedFrame } from './SandboxedFrame'

interface ArtifactMessage {
  type?: string
  height?: number
  message?: string
  text?: string
  files?: unknown[]
  href?: string
  name?: string
  title?: string
  state?: unknown
  id?: string
  path?: string
  wheel?: unknown
}

// How tall each artifact last drew, so that one drawn again has its room from
// the first frame.
const drawnHeights = new Map<string, number>()

export function ArtifactFrame({ input, data, agentState, viewState, pluginView = false, fill = false, forwardWheel = false, assetOrigin, pending = false, executionError = '', onSendPrompt, onOpenLink, onOpenView, onViewState, onResolveAsset }: {
  input: ArtifactInput | { title: string; file: HTMLFile; loadingMessages?: never }
  // A page fills its container and scrolls inside itself, instead of growing to its content.
  fill?: boolean
  forwardWheel?: boolean
  data?: unknown
  agentState?: AgentState
  viewState?: unknown
  pluginView?: boolean
  assetOrigin?: string
  pending?: boolean
  executionError?: string
  onSendPrompt?: (text: string, files: File[]) => void
  onOpenLink?: (href: string) => boolean
  onOpenView?: (name: string, title: string) => void
  onViewState?: (state: unknown) => void
  onResolveAsset?: (path: string) => Promise<ResolvedAsset>
}) {
  const theme = useArtifactThemeCSS()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const savedViewState = useRef(viewState)
  const key = useMemo(() => 'file' in input ? input.title : artifactSourceKey(input), [input])
  const [height, setHeight] = useState(() => drawnHeights.get(key) ?? ARTIFACT_START_HEIGHT)
  const [error, setError] = useState('')
  const [built] = useState({ data, agentState })
  const hasResolveAsset = Boolean(onResolveAsset)
  const doc = useMemo(() => {
    if (executionError) return ''
    if ('file' in input) return buildHTMLFileDocument(input.file, theme)
    return buildArtifactDocument(input, theme, {
      ...built,
      viewState: savedViewState.current,
      pluginView,
      forwardWheel,
      assetOrigin,
      resolveAsset: hasResolveAsset,
    })
  }, [assetOrigin, built, executionError, forwardWheel, hasResolveAsset, input, pluginView, theme])
  const sendData = useCallback(() => {
    const frame = frameRef.current?.contentWindow
    if (data !== built.data) frame?.postMessage({ type: 'jaz:canvas-data', data }, '*')
    if (agentState) frame?.postMessage({ type: 'jaz:artifact-agent-state', state: agentState }, '*')
  }, [built, data, agentState])
  useEffect(sendData, [sendData])

  const heightThrottleRef = useRef<ReturnType<typeof createHeightThrottle> | null>(null)

  useEffect(() => {
    const startHeight = drawnHeights.get(key) ?? ARTIFACT_START_HEIGHT
    setHeight(startHeight)
    setError('')
    const throttle = createHeightThrottle(
      (drawn) => {
        drawnHeights.set(key, drawn)
        setHeight(drawn)
      },
      { initial: startHeight },
    )
    heightThrottleRef.current = throttle
    return () => {
      throttle.dispose()
      if (heightThrottleRef.current === throttle) heightThrottleRef.current = null
    }
  }, [doc, key])

  useEffect(() => {
    const onMessage = (event: MessageEvent<ArtifactMessage>) => {
      if (event.source !== frameRef.current?.contentWindow) return
      const message = event.data
      if (!fill && message?.type === 'jaz:artifact-height') {
        heightThrottleRef.current?.push(message.height)
      }
      if (message?.type === 'jaz:artifact-error' && typeof message.message === 'string') {
        const error = artifactErrorForDisplay(message.message)
        if (error) setError(error)
      }
      if (message?.type === 'jaz:artifact-link' && typeof message.href === 'string') {
        if (!canOpenFrameLink(frameRef.current)) return
        if (!onOpenLink?.(message.href) && isWebLink(message.href)) window.open(message.href, '_blank', 'noopener,noreferrer')
      }
      if (message?.type === 'jaz:artifact-open-view' && typeof message.name === 'string' && typeof message.title === 'string') onOpenView?.(message.name, message.title)
      if (message?.type === 'jaz:artifact-view-state' && onViewState) {
        savedViewState.current = message.state ?? null
        onViewState(savedViewState.current)
      }
      if (forwardWheel && message?.type === 'jaz:canvas-wheel') {
        forwardCanvasWheel(frameRef.current, message.wheel)
      }
      if (message?.type === 'jaz:artifact-send-prompt' && typeof message.text === 'string') {
        const text = message.text.trim()
        const files = message.files ?? []
        if (text && Array.isArray(files) && files.every((file) => file instanceof File)) onSendPrompt?.(text, files)
      }
      if (message?.type === 'jaz:artifact-resolve-asset' && typeof message.id === 'string' && typeof message.path === 'string') {
        const source = frameRef.current?.contentWindow
        const requestId = message.id
        if (!onResolveAsset) {
          source?.postMessage({ type: 'jaz:artifact-resolve-asset-result', id: requestId, error: 'Asset resolution is unavailable' }, '*')
          return
        }
        void onResolveAsset(message.path).then(
          (asset) => {
            if (frameRef.current?.contentWindow === source) {
              source?.postMessage({ type: 'jaz:artifact-resolve-asset-result', id: requestId, asset }, '*')
            }
          },
          (err: unknown) => {
            if (frameRef.current?.contentWindow === source) {
              source?.postMessage({
                type: 'jaz:artifact-resolve-asset-result',
                id: requestId,
                error: err instanceof Error ? err.message : 'Could not resolve asset',
              }, '*')
            }
          },
        )
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [fill, forwardWheel, onOpenLink, onOpenView, onResolveAsset, onSendPrompt, onViewState])

  const displayError = executionError || error

  return (
    <div className={fill ? 'h-full w-full' : 'w-full'}>
      {displayError ? (
        <pre className="m-0 whitespace-pre-wrap bg-danger-soft px-3 py-2 font-mono text-[12px] text-danger">
          {displayError}
        </pre>
      ) : pending ? (
        <div className="flex min-h-10 items-center gap-1.5 px-3 py-2 text-[11px] text-ink-3">
          <LoaderCircle className="size-3 animate-spin text-running" aria-hidden />
          {input.loadingMessages?.[0] ?? 'Rendering'}
        </div>
      ) : (
        // A replacement document must not inherit focus or queued messages from the previous one.
        <SandboxedFrame
          key={typeof doc === 'string' ? doc : theme}
          ref={frameRef}
          title={input.title}
          document={doc}
          onLoad={sendData}
          style={fill ? undefined : { height }}
          className={`block w-full border-0 bg-transparent ${fill ? 'h-full' : ''}`}
        />
      )}
    </div>
  )
}
