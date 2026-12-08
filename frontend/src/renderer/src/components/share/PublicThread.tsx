import { useQuery } from '@tanstack/react-query'
import { File as FileIcon } from 'lucide-react'
import { useMemo } from 'react'
import { MarkdownImage } from '@/components/session/MarkdownImage'
import { THREAD_COLUMN_CLASS } from '@/components/session/threadLayout'
import { PublicFrame } from '@/components/share/PublicFrame'
import { PublicMarkdown } from '@/components/share/PublicMarkdown'
import { Skeleton } from '@/components/ui/Skeleton'
import {
  fetchPublicShareText,
  publicShareAssetPath,
  publicThreadItems,
  type PublicShareArtifact,
  type PublicShareMessage,
  type PublicShareThread,
} from '@/lib/publicShare'

// A shared thread, read top to bottom as it was in the workspace: what was
// asked, what was answered, and the artifacts shown along the way.
export function PublicThread({ token, thread }: { token: string; thread: PublicShareThread }) {
  const items = useMemo(() => publicThreadItems(thread), [thread])
  return (
    <div className={`${THREAD_COLUMN_CLASS} flex flex-col gap-7 pt-4 pb-20`}>
      {items.map((item) => 'message' in item
        ? <PublicMessage key={item.seq} token={token} message={item.message} />
        : <PublicArtifact key={item.seq} token={token} artifact={item.artifact} />)}
    </div>
  )
}

function PublicMessage({ token, message }: { token: string; message: PublicShareMessage }) {
  const media = <PublicMedia token={token} message={message} />
  if (message.role === 'user') {
    return (
      <div className="flex flex-col items-end gap-2">
        {media}
        {message.content ? (
          <div className="min-w-0 max-w-[84%] rounded-card bg-surface px-3.5 py-2.5 text-sm [overflow-wrap:break-word] [&_p]:whitespace-pre-line">
            <PublicMarkdown text={message.content} />
          </div>
        ) : null}
      </div>
    )
  }
  return (
    <div className="flex min-w-0 max-w-[var(--prose-max)] flex-col items-start gap-2">
      {message.content ? <PublicMarkdown text={message.content} /> : null}
      {media}
    </div>
  )
}

function PublicMedia({ token, message }: { token: string; message: PublicShareMessage }) {
  const images = message.images ?? []
  const files = message.attachments ?? []
  if (!images.length && !files.length) return null
  return (
    <div className={`flex max-w-[84%] flex-wrap items-end gap-2 ${message.role === 'user' ? 'justify-end' : ''}`}>
      {images.map((image, index) => (
        <PublicPicture key={index} src={`data:${image.media_type};base64,${image.base64}`} alt="Attached image" />
      ))}
      {files.map((file) => {
        const path = publicShareAssetPath(token, 'attachments', file.id)
        return file.mime_type.startsWith('image/') ? (
          <PublicPicture key={file.id} src={path} alt={file.name} />
        ) : (
          <a
            key={file.id}
            href={`${path}?download=1`}
            download={file.name}
            className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-surface px-2.5 py-1.5 text-sm text-ink ring-1 ring-inset ring-border/70 transition-colors duration-150 hover:bg-surface-2"
          >
            <FileIcon size={13} className="shrink-0 text-ink-3" aria-hidden />
            <span className="min-w-0 truncate">{file.name}</span>
          </a>
        )
      })}
    </div>
  )
}

function PublicPicture({ src, alt }: { src: string; alt: string }) {
  return <div className="max-w-60 [&_img]:max-h-60"><MarkdownImage src={src} alt={alt} /></div>
}

function PublicArtifact({ token, artifact }: { token: string; artifact: PublicShareArtifact }) {
  const path = publicShareAssetPath(token, 'artifacts', artifact.seq)
  const code = useQuery({ queryKey: [path], queryFn: ({ signal }) => fetchPublicShareText(path, signal) })
  return (
    <div className="w-full">
      <div className="flex h-8 items-center text-[12.5px] text-ink-3">
        <span className="min-w-0 truncate">{artifact.title}</span>
      </div>
      {code.data !== undefined ? (
        <PublicFrame title={artifact.title} code={code.data} />
      ) : code.isError ? (
        <p className="text-[12.5px] text-ink-3">This artifact is no longer available.</p>
      ) : (
        <Skeleton className="h-[280px]" />
      )}
    </div>
  )
}
