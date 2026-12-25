import { canOpenFrameLink, isWebLink } from '@/lib/artifacts'
import { useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildArtifactDocument, buildComponentDocument, forwardCanvasWheel } from '@/lib/artifactDocument'
import type { CanvasFile } from '@/lib/api/canvas'
import { apiRequestRevision } from '@/lib/api/client'
import { effectiveCloudRunId, localSessionPDFBlob, readSessionFile, sessionFileBytes } from '@/lib/api/sessions'
import { useObjectUrl } from '@/lib/hooks/useObjectUrl'
import { useSessionFileRawUrl } from '@/lib/hooks/useSessionFileRawUrl'
import { useModelViewerConnected } from '@/lib/modelViewer'
import { keys } from '@/lib/query/keys'
import { RenderedMarkdown } from '@/components/session/MessageMarkdown'
import { FileReaderLinkProvider, useFileLinks } from '@/lib/fileLinks'
import { extension, fileName, viewerFor, type Viewer } from './board'
import { useCanvas, useCanvasUI } from './canvasContext'
import { FitContent } from '@/components/canvas/FitContent'
import { ViewerFrame } from './ViewerFrame'

const CadViewer = lazy(() => import('./CadViewer'))
const DxfViewer = lazy(() => import('./DxfViewer'))

// The viewer a file opens in on the board. Models are plain files while the 3D
// model viewer is disconnected.
export function useViewerFor(): (path: string) => Viewer {
  const models = useModelViewerConnected()
  return (path) => {
    const viewer = viewerFor(path)
    return viewer === 'cad' && !models ? 'file' : viewer
  }
}

export function FileViewer({ id, file, data }: { id: string; file: CanvasFile; data: unknown }) {
  const { view } = useCanvas()
  const kind = useViewerFor()(file.path)
  if (!file.version) {
    return <ViewerFrame id={id}><div className="canvas-viewer-empty">File missing</div></ViewerFrame>
  }
  switch (kind) {
    case 'component':
      return <ComponentFrame id={id} code={view.components[id]?.code} error={view.components[id]?.error} data={data} />
    case 'cad':
      return <ModelViewer key={file.version} id={id} path={file.path} />
    case 'image':
    case 'pdf':
    case 'dxf':
      return <BinaryFileViewer id={id} file={file} kind={kind} />
    case 'markdown':
    case 'csv':
    case 'html':
      return <TextFileViewer id={id} file={file} data={data} />
    case 'file':
      return <ViewerFrame id={id}><div className="canvas-viewer-empty">{extension(file.path).toUpperCase() || 'File'}</div></ViewerFrame>
  }
}

function ModelViewer({ id, path }: { id: string; path: string }) {
  const { sessionId, cloudRunId } = useCanvas()
  const active = useCanvasUI((ui) => ui.focused === id)
  const load = useCallback((signal: AbortSignal) => sessionFileBytes(sessionId, path, signal, cloudRunId), [sessionId, path, cloudRunId])
  return (
    <Suspense fallback={<ViewerFrame id={id} focusable><div className="canvas-viewer-empty">Opening…</div></ViewerFrame>}>
      <CadViewer load={load} path={path} active={active} frame={({ model, status, views, view, choose }) => (
        <ViewerFrame id={id} status={status} focusable controls={views.map(({ value, label }) => (
          <button key={value} type="button" className={view === value ? 'on' : ''} onClick={() => choose(value)}>{label}</button>
        ))}>
          {model}
        </ViewerFrame>
      )} />
    </Suspense>
  )
}

function BinaryFileViewer({ id, file, kind }: { id: string; file: CanvasFile; kind: 'image' | 'pdf' | 'dxf' }) {
  const { sessionId, cloudRunId } = useCanvas()
  const focused = useCanvasUI((ui) => ui.focused === id)
  const localPDF = kind === 'pdf' && !effectiveCloudRunId(sessionId, cloudRunId)
  const raw = useSessionFileRawUrl(sessionId, localPDF ? '' : file.path, cloudRunId)
  // The native PDF viewer needs a PDF URL outside the raw response's sandbox.
  const pdf = useQuery({
    queryKey: ['canvas-pdf', apiRequestRevision(), sessionId, file.path, file.version],
    queryFn: ({ signal }) => localSessionPDFBlob(sessionId, file.path, signal),
    enabled: localPDF,
  })
  const pdfUrl = useObjectUrl(localPDF ? pdf.data : undefined)
  const src = localPDF ? pdfUrl : raw.url && `${raw.url}${raw.url.includes('?') ? '&' : '?'}v=${encodeURIComponent(file.version ?? '')}`
  if (!src) {
    const error = localPDF ? pdf.error : raw.error
    return (
      <ViewerFrame id={id} focusable={kind === 'pdf'} paper={kind === 'pdf'}>
        <div className="canvas-viewer-empty">{error?.message ?? 'Opening…'}</div>
      </ViewerFrame>
    )
  }
  switch (kind) {
    case 'image':
      return (
        <ViewerFrame id={id}>
          <img className="canvas-image" src={src} alt={fileName(file.path)} draggable={false} onError={raw.renewExpired} />
        </ViewerFrame>
      )
    case 'pdf':
      return (
        <ViewerFrame id={id} focusable paper>
          <iframe className="canvas-frame" title={fileName(file.path)} src={`${src}#${focused ? 'view=FitH' : 'toolbar=0&view=FitH'}`} />
        </ViewerFrame>
      )
    case 'dxf':
      return (
        <Suspense fallback={<ViewerFrame id={id} focusable paper><div className="canvas-viewer-empty">Opening…</div></ViewerFrame>}>
          <DxfViewer id={id} src={src} />
        </Suspense>
      )
  }
}

const NOOP_OPEN_FILE = () => {}

function TextFileViewer({ id, file, data }: { id: string; file: CanvasFile; data: unknown }) {
  const { sessionId, cloudRunId, theme } = useCanvas()
  const files = useFileLinks()
  const read = useQuery({
    queryKey: [...keys.sessionFile(sessionId, file.path), ...(cloudRunId ? ['cloud', cloudRunId] : []), file.version],
    queryFn: ({ signal }) => readSessionFile(sessionId, file.path, signal, cloudRunId),
    staleTime: Infinity,
  })
  const viewer = viewerFor(file.path)
  const text = read.data?.content ?? ''
  const openFile = files?.onOpen ?? NOOP_OPEN_FILE
  const fitted = useMemo(() => {
    const content = viewer === 'csv'
      ? <CsvTable text={text} />
      : (
        <FileReaderLinkProvider sessionId={sessionId} cloudRunId={cloudRunId} documentPath={file.path} onOpen={openFile}>
          <RenderedMarkdown text={text} />
        </FileReaderLinkProvider>
      )
    return <FitContent>{content}</FitContent>
  }, [viewer, text, sessionId, cloudRunId, file.path, openFile])
  if (read.isError) return <ViewerFrame id={id}><div className="canvas-viewer-empty">{read.error.message}</div></ViewerFrame>
  if (viewer === 'html') {
    return (
      <ViewerFrame id={id}>
        <SandboxFrame id={id} title={fileName(file.path)} source={text + theme} data={data} build={(saved) => buildArtifactDocument({ title: fileName(file.path), code: text, loadingMessages: [] }, theme, { canvas: true, data: saved })} />
      </ViewerFrame>
    )
  }
  return (
    <ViewerFrame id={id}>
      <div className="canvas-text-file nodrag nopan">{fitted}</div>
    </ViewerFrame>
  )
}

function CsvTable({ text }: { text: string }) {
  const rows = text.trim().split(/\r?\n/).map(splitCsvLine)
  const [head, ...body] = rows
  return (
    <table className="canvas-csv">
      <thead>
        <tr>{head?.map((cell, i) => <th key={i}>{cell}</th>)}</tr>
      </thead>
      <tbody>
        {body.map((row, r) => (
          <tr key={r}>{row.map((cell, i) => <td key={i}>{cell}</td>)}</tr>
        ))}
      </tbody>
    </table>
  )
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (char === '"' && quoted && line[i + 1] === '"') {
      cell += '"'
      i++
    } else if (char === '"') {
      quoted = !quoted
    } else if (char === ',' && !quoted) {
      cells.push(cell)
      cell = ''
    } else {
      cell += char
    }
  }
  return [...cells, cell]
}

function ComponentFrame({ id, code, error, data }: { id: string; code?: string; error?: string; data: unknown }) {
  const { theme } = useCanvas()
  if (!code) {
    return <ViewerFrame id={id}><div className="canvas-component-error">{error || 'Compiling…'}</div></ViewerFrame>
  }
  return (
    <ViewerFrame id={id}>
      <SandboxFrame key={id} id={id} title={id} source={code + theme} data={data} build={(saved) => buildComponentDocument(code, theme, saved)} />
    </ViewerFrame>
  )
}

interface FrameMessage {
  type?: string
  message?: string
  text?: string
  href?: string
  data?: unknown
  wheel?: unknown
}

const MOST_DATA = 200_000

// An opaque-origin frame: agent code runs here without access to the app,
// talking back only through the artifact bridge's messages. Its document is
// rebuilt when its source changes; a change to the item's saved data reaches
// the running frame as a message instead.
function SandboxFrame({ id, title, source, data, build }: { id: string; title: string; source: string; data: unknown; build: (data: unknown) => string }) {
  const { prompt, commit } = useCanvas()
  const frame = useRef<HTMLIFrameElement>(null)
  const [error, setError] = useState('')
  const [built, setBuilt] = useState(() => ({ source, document: build(data) }))
  if (built.source !== source) {
    setBuilt({ source, document: build(data) })
    setError('')
  }
  const tell = useCallback(() => {
    frame.current?.contentWindow?.postMessage({ type: 'jaz:canvas-data', data: data ?? null }, '*')
  }, [data])
  useEffect(tell, [tell])
  useEffect(() => {
    const onMessage = (event: MessageEvent<FrameMessage>) => {
      if (event.source !== frame.current?.contentWindow) return
      const message = event.data
      if (message?.type === 'jaz:artifact-error') setError(message.message ?? 'Component error')
      if (message?.type === 'jaz:artifact-link' && isWebLink(message.href)) {
        if (!canOpenFrameLink(frame.current)) return
        window.open(message.href, '_blank', 'noopener,noreferrer')
      }
      if (message?.type === 'jaz:artifact-send-prompt' && message.text?.trim()) prompt(message.text.trim())
      if (message?.type === 'jaz:canvas-data') {
        const saved = JSON.stringify(message.data ?? null)
        if (saved.length > MOST_DATA) setError('Saved data is too large')
        else if (saved !== JSON.stringify(data ?? null)) commit({ nodes: [{ id, data: message.data ?? null }] })
      }
      if (message?.type === 'jaz:canvas-wheel') {
        forwardCanvasWheel(frame.current, message.wheel)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [id, data, prompt, commit])
  return (
    <>
      <iframe ref={frame} className="canvas-frame" title={title} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" srcDoc={built.document} onLoad={tell} />
      {error ? <div className="canvas-component-error overlay">{error}</div> : null}
    </>
  )
}
