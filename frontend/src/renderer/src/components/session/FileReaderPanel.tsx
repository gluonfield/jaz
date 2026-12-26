import { useQuery } from '@tanstack/react-query'
import { FileText, LoaderCircle } from 'lucide-react'
import { lazy, memo, Suspense, useCallback, useMemo, useState } from 'react'
import type { AppSource } from '@/components/apps/SaveAsApp'
import { SandboxedFrame } from '@/components/artifacts/SandboxedFrame'
import { HighlightedCodeLine, useSyntaxHighlightedLines } from '@/components/session/HighlightedCode'
import { DocumentEditor, isEditableDocument } from '@/components/document/DocumentEditor'
import { FileReaderLinkProvider, RenderedMarkdown } from '@/components/session/MessageMarkdown'
import { ApiError } from '@/lib/api/client'
import { effectiveCloudRunId, grantSessionAsset, healthQuery, sessionFileBytes, sessionFileQuery, sessionHTMLFileQuery } from '@/lib/api/sessions'
import { buildHTMLFileDocument } from '@/lib/artifactDocument'
import { useArtifactThemeCSS } from '@/lib/hooks/useArtifactThemeCSS'
import { useSessionFileRawUrl } from '@/lib/hooks/useSessionFileRawUrl'
import { useFileLocation } from '@/lib/hooks/useFileLocation'
import { useRefetchAfterWork } from '@/lib/hooks/useRefetchAfterWork'
import type { HealthResponse } from '@/lib/api/types'
import type { SendMessageHandler } from '@/lib/sendMessage'
import { markdownDocumentTitle } from '@/lib/markdownDocuments'
import { useModelViewerConnected } from '@/lib/modelViewer'
import { FileActions } from '@/components/session/FileActions'
import { Button } from '@/components/ui/Button'
import { documentFormat, isAbsoluteFilePath, isMarkdownPath, normalizeFilePath, resolveFileLink, resolvePageLink, type FileLocation, type FileReference } from '@shared/fileReader'

const SpreadsheetFileView = lazy(() => import('@/components/session/SpreadsheetFileView'))
const PDFFileView = lazy(() => import('@/components/session/PDFFileView'))
const PptxFileView = lazy(() => import('@/components/session/PptxFileView'))
const WordFileView = lazy(() => import('@/components/session/WordFileView'))
const ModelFileView = lazy(() => import('@/components/session/ModelFileView'))

export const FileReaderPanel = memo(function FileReaderPanel({
  sessionId,
  cloudRunId,
  fileRoot,
  fileRef,
  visible,
  working = false,
  onSend,
  onOpenFile,
}: {
  sessionId: string
  cloudRunId?: string
  fileRoot?: string
  fileRef: FileReference | null
  visible: boolean
  working?: boolean
  onSend?: SendMessageHandler
  onOpenFile: (file: FileReference) => void
}) {
  const filePath = fileRef?.path ?? ''
  const inputId = fileRef?.inputId
  const target = useMemo(() => ({ path: filePath, inputId }), [filePath, inputId])
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  const loadBytes = useCallback((signal: AbortSignal) => sessionFileBytes(sessionId, target, signal, runId), [sessionId, target, runId])
  const resolvePdfUrl = useCallback(async (signal: AbortSignal) => {
    const trimmed = target.path.trim()
    if (!trimmed) return null
    if (!runId && (trimmed.startsWith('/') || trimmed.includes('\\') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed))) {
      return null
    }
    try {
      const asset = await grantSessionAsset(sessionId, { ...target, path: trimmed }, signal, runId)
      return asset.url || null
    } catch {
      return null
    }
  }, [sessionId, target, runId])
  const format = documentFormat(filePath)
  const modelViewer = useModelViewerConnected()
  const markdown = format === 'md'
  const spreadsheet = format === 'spreadsheet'
  const source = { sessionId, cloudRunId: runId, file: target }
  const readerKey = JSON.stringify([sessionId, runId, inputId, filePath])
  const location = fileRef?.location
  let reader
  if (format === 'pdf') {
    reader = <PDFFileView load={loadBytes} resolveUrl={resolvePdfUrl} location={location} visible={visible} />
  } else if (format === 'docx') {
    reader = <WordFileView load={loadBytes} location={location} visible={visible} />
  } else if (format === 'pptx') {
    reader = <PptxFileView {...source} working={working} visible={visible} location={location} onSend={onSend} />
  } else if (format === 'cad' && modelViewer) {
    reader = <ModelFileView load={loadBytes} path={filePath} />
  }
  const scrollsInternally = Boolean(reader) || spreadsheet
  const image = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(filePath)
  const follows = (markdown || spreadsheet) && working && !inputId
  const file = useQuery({ ...sessionFileQuery(sessionId, target, runId), enabled: visible && Boolean(filePath) && !reader && !image && format !== 'html', refetchInterval: follows ? 2000 : false })
  useRefetchAfterWork(follows, file.refetch)
  const health = useQuery({ ...healthQuery, enabled: visible && Boolean(filePath) && !runId })
  const [draft, setDraft] = useState('')
  const [inputError, setInputError] = useState('')

  const submit = () => {
    const next = resolveFileLink(draft) ?? (draft.trim() ? { path: draft.trim() } : null)
    if (!next) {
      setInputError('Enter a file path.')
      return
    }
    setInputError('')
    onOpenFile(next)
  }

  if (format === 'html') {
    return <HTMLFileView {...source} fileRoot={fileRoot} visible={visible} onOpenFile={onOpenFile} />
  }
  if (markdown && file.data && isEditableDocument(file.data)) {
    return <DocumentEditor key={readerKey} sessionId={sessionId} cloudRunId={runId} path={filePath} file={file.data} location={location} active={visible} onOpenFile={onOpenFile} />
  }
  const content = file.data?.binary || file.data?.truncated ? undefined : file.data?.content
  const app: AppSource | undefined = (markdown || format === 'svg') && file.data && content?.trim() ? {
    sourceKey: inputId ? `upload:${inputId}` : file.data.path,
    bundle: () => markdown
      ? { title: markdownDocumentTitle(content, filePath), kind: 'document', entry: 'index.md', markdown: content }
      : { title: filePath.split(/[\\/]/).at(-1) || 'Artifact', kind: 'artifact', entry: 'index.svg', html: content },
  } : undefined

  return (
    <div className="flex h-full min-h-0 flex-col">
      {filePath ? <FileActions {...source} app={app} /> : <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
        className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3"
      >
        <FileText size={15} className="shrink-0 text-ink-3" aria-hidden />
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Path to a file"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-ink outline-none placeholder:text-ink-3"
        />
      </form>}
      {inputError ? (
        <p className="shrink-0 border-b border-border px-3 py-2 text-[12px] text-danger">
          {inputError}
        </p>
      ) : null}
      <div className={`min-h-0 flex-1 bg-bg ${scrollsInternally ? 'overflow-hidden' : 'overflow-auto'}`}>
        {!filePath ? (
          <div className="flex h-full items-center justify-center px-8 text-center text-[13px] text-ink-3">
            No file selected.
          </div>
        ) : format === 'svg' && content ? (
          <div className="flex h-full items-center justify-center p-4">
            <img src={`data:image/svg+xml,${encodeURIComponent(content)}`} alt={filePath} className="max-h-full max-w-full object-contain" />
          </div>
        ) : image || (format === 'svg' && !file.isPending) ? (
          <SessionImageFileView key={readerKey} sessionId={sessionId} cloudRunId={runId} path={filePath} />
        ) : reader ? (
          <Suspense key={readerKey} fallback={<p className="p-3 text-[12px] text-ink-3">Loading document…</p>}>
            {reader}
          </Suspense>
        ) : spreadsheet && file.isSuccess ? (
          <Suspense fallback={<p className="p-3 text-[12px] text-ink-3">Loading spreadsheet…</p>}>
            <SpreadsheetFileView key={`${readerKey}:${location?.sheet ?? ''}:${location?.range ?? ''}`} {...source} version={file.data?.version} visible={visible} initialSheet={location?.sheet} initialSelection={location?.range} />
          </Suspense>
        ) : file.isPending ? (
          <div className="flex items-center gap-2 px-3 py-4 text-[12px] text-ink-3">
            <LoaderCircle size={13} className="animate-spin" aria-hidden />
            Loading file…
          </div>
        ) : file.isError ? (
          !runId && health.isPending ? (
            <div className="flex items-center gap-2 px-3 py-4 text-[12px] text-ink-3">
              <LoaderCircle size={13} className="animate-spin" aria-hidden />
              Checking backend…
            </div>
          ) : !runId && unsupportedFileReader(file.error, health.data) ? (
            <p className="px-3 py-4 text-[12px] text-danger">
              This backend does not expose server-side file reading. Restart or update the Jaz server, then try again.
            </p>
          ) : (
            <p className="px-3 py-4 text-[12px] text-danger">{markdown ? 'Couldn’t open this document. Try opening it again.' : <>Couldn&apos;t open the file: {file.error.message}</>}</p>
          )
        ) : file.data.binary ? (
          <p className="px-3 py-4 text-[12px] text-ink-3">Binary file — no text preview.</p>
        ) : (
          <FilePreview
            sessionId={sessionId}
            cloudRunId={runId}
            path={file.data.path}
            content={file.data.content ?? ''}
            location={location}
            onOpenFile={onOpenFile}
            active={visible}
          />
        )}
      </div>
    </div>
  )
})

function FilePreview({
  sessionId,
  cloudRunId,
  path,
  content,
  location,
  onOpenFile,
  active,
}: {
  sessionId: string
  cloudRunId?: string
  path: string
  content: string
  location?: FileLocation
  onOpenFile: (file: FileReference) => void
  active: boolean
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  useFileLocation(root, location, content, active)
  if (isMarkdownPath(path)) {
    return (
      <FileReaderLinkProvider sessionId={sessionId} cloudRunId={cloudRunId} documentPath={path} onOpen={onOpenFile}>
        <div ref={setRoot} className="document-reader"><RenderedMarkdown text={content} className="file-prose" artifactPreview={!active} /></div>
      </FileReaderLinkProvider>
    )
  }
  return <div ref={setRoot}><FileTextView path={path} content={content} /></div>
}

function HTMLFileView({ sessionId, cloudRunId, file, fileRoot, visible, onOpenFile }: {
  sessionId: string
  cloudRunId?: string
  file: FileReference
  fileRoot?: string
  visible: boolean
  onOpenFile: (file: FileReference) => void
}) {
  const { data, error, isPending } = useQuery({ ...sessionHTMLFileQuery(sessionId, file, cloudRunId), enabled: visible })
  const theme = useArtifactThemeCSS()
  const doc = useMemo(() => data && buildHTMLFileDocument(data, theme), [data, theme])
  const path = !cloudRunId && fileRoot && !isAbsoluteFilePath(file.path)
    ? normalizeFilePath(`${fileRoot}/${file.path}`)
    : data?.path ?? file.path
  const title = path.split(/[\\/]/).at(-1) || 'Artifact'
  const app: AppSource | undefined = data?.blob.size ? {
    sourceKey: file.inputId ? `upload:${file.inputId}` : path,
    bundle: () => ({ title, kind: 'artifact', entry: 'index.html', html: data.blob }),
  } : undefined
  const openLink = (href: string) => {
    const target = resolvePageLink(href, path)
    if (target) onOpenFile(target)
    return Boolean(target)
  }
  return (
    <div className="h-full min-h-0 overflow-hidden bg-bg">
      <FileActions sessionId={sessionId} cloudRunId={cloudRunId} file={file} app={app} />
      {doc ? <SandboxedFrame document={doc} title={title} className="block h-full w-full border-0" onOpenLink={openLink} />
        : <p className="px-3 py-4 text-[12px] text-ink-3">{error?.message ?? (isPending ? 'Loading file…' : 'Binary file — no text preview.')}</p>}
    </div>
  )
}

function unsupportedFileReader(error: unknown, health?: HealthResponse): boolean {
  if (health?.capabilities?.session_file_read) return false
  return error instanceof ApiError && error.status === 404 && error.message.trim().toLowerCase() === 'not found'
}

function FileTextView({
  path,
  content,
}: {
  path: string
  content: string
}) {
  const lines = useMemo(() => content.split('\n'), [content])
  const highlighted = useSyntaxHighlightedLines(path, lines)
  return (
    <div className="overflow-x-auto bg-bg/45 font-mono text-[12px] leading-[1.55] select-text">
      <table className="w-full min-w-max border-separate border-spacing-0">
        <tbody>
          {lines.map((line, index) => {
            const lineNo = index + 1
            return (
              <tr key={index} data-file-line={lineNo}>
                <td className="w-12 min-w-12 pr-2 text-right align-top text-[11px] text-ink-3 tabular-nums select-none">
                  {lineNo}
                </td>
                <td className="whitespace-pre pr-5 align-top text-ink-2 select-text">
                  <HighlightedCodeLine text={line} tokens={highlighted?.[index]} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function SessionImageFileView({ sessionId, path, cloudRunId }: { sessionId: string; path: string; cloudRunId?: string }) {
  const { url, error, refetch, renewExpired } = useSessionFileRawUrl(sessionId, path, cloudRunId)
  const name = path.split(/[\\/]/).at(-1) ?? 'Image'
  const [failedSource, setFailedSource] = useState('')
  return error || failedSource === url ? <div className="flex items-center gap-2 px-3 py-4 text-[12px]">
    <p className="text-danger">Couldn’t open this image.</p>
    <Button size="sm" onClick={() => {
      setFailedSource('')
      void refetch?.()
    }}>Retry</Button>
  </div> : (
    <div className="flex h-full items-center justify-center p-4">
      <img src={url} alt={name} referrerPolicy="no-referrer" onError={() => {
        if (!renewExpired()) setFailedSource(url ?? '')
      }}
        className="max-h-full max-w-full object-contain outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10" />
    </div>
  )
}
