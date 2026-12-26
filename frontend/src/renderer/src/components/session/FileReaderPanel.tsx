import { useQuery } from '@tanstack/react-query'
import { FileText, LoaderCircle } from 'lucide-react'
import { lazy, memo, Suspense, useCallback, useMemo, useState } from 'react'
import type { AppSource } from '@/components/apps/SaveAsApp'
import { ArtifactFrame } from '@/components/artifacts/ArtifactFrame'
import { HighlightedCodeLine, useSyntaxHighlightedLines } from '@/components/session/HighlightedCode'
import { DocumentEditor, isEditableDocument } from '@/components/document/DocumentEditor'
import { FileReaderLinkProvider, RenderedMarkdown } from '@/components/session/MessageMarkdown'
import { ApiError } from '@/lib/api/client'
import { effectiveCloudRunId, grantSessionAsset, healthQuery, sessionFileBytes, sessionFileQuery } from '@/lib/api/sessions'
import type { HTMLFile } from '@/lib/artifacts'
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
  const scrollsInternally = Boolean(reader) || spreadsheet || format === 'html'
  const image = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(filePath)
  const follows = (markdown || spreadsheet) && working && !inputId
  const file = useQuery({ ...sessionFileQuery(sessionId, target, runId), enabled: visible && Boolean(filePath) && !reader && !image, refetchInterval: follows ? 2000 : false })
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

  if (markdown && file.data && isEditableDocument(file.data)) {
    return <DocumentEditor key={readerKey} sessionId={sessionId} cloudRunId={runId} path={filePath} file={file.data} location={location} active={visible} onOpenFile={onOpenFile} />
  }
  const content = file.data?.binary || file.data?.truncated ? undefined : file.data?.content
  const html = file.data?.html
  const path = html && !runId && fileRoot && !isAbsoluteFilePath(filePath)
    ? normalizeFilePath(`${fileRoot}/${filePath}`)
    : file.data?.path ?? filePath
  const sourceKey = inputId ? `upload:${inputId}` : path
  let app: AppSource | undefined
  if (markdown && content?.trim()) {
    app = { sourceKey, bundle: () => ({ title: markdownDocumentTitle(content, filePath), kind: 'document', entry: 'index.md', markdown: content }) }
  } else if (html?.blob.size || (format === 'svg' && content?.trim())) {
    const title = filePath.split(/[\\/]/).at(-1) || 'Artifact'
    app = { sourceKey, bundle: () => ({ title, kind: 'artifact', entry: `index.${format}`, html: html?.blob ?? content }) }
  }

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
        ) : html ? (
          <HTMLFileView key={readerKey + (file.data.version ?? file.dataUpdatedAt)} path={path} file={html} onOpenFile={onOpenFile} />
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

// A local page runs in the artifact sandbox, filling the reader, and its
// links to workspace files open beside it.
function HTMLFileView({ path, file, onOpenFile }: { path: string; file: HTMLFile; onOpenFile: (file: FileReference) => void }) {
  const input = useMemo(() => ({ title: path.split(/[\\/]/).at(-1) ?? path, file }), [path, file])
  const openLink = useCallback((href: string) => {
    const file = resolvePageLink(href, path)
    if (file) onOpenFile(file)
    return Boolean(file)
  }, [path, onOpenFile])
  return <ArtifactFrame input={input} fill onOpenLink={openLink} />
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
