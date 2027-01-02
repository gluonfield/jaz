import { AudioLines } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { playbackFormat, type FileReference } from '@shared/fileReader'
import { ImageFileView } from '@/components/session/ImageFileView'
import { Button } from '@/components/ui/Button'
import { useSessionFileRawUrl } from '@/lib/hooks/useSessionFileRawUrl'

export function SessionMediaFileView({ sessionId, file, cloudRunId, visible }: {
  visible: boolean
  sessionId: string
  file: FileReference
  cloudRunId?: string
}) {
  const source = useSessionFileRawUrl(sessionId, file, cloudRunId)
  return <MediaFileView visible={visible} path={file.path} {...source} />
}

export function MediaFileView({ path, visible, url, error, refetch, renewExpired }: {
  visible: boolean
  path: string
  url: string | undefined
  error?: Error | null
  refetch?: () => void
  renewExpired?: () => boolean
}) {
  const kind = playbackFormat(path)
  const [failedSource, setFailedSource] = useState<string>()
  if (error || (url && failedSource === url)) {
    return (
      <div className="flex items-center gap-2 px-3 py-4 text-[12px]">
        <p className="text-danger">{kind ? `Couldn’t play this ${kind}.` : 'Couldn’t open this image.'}</p>
        <Button size="sm" onClick={() => {
          setFailedSource(undefined)
          refetch?.()
        }}>Retry</Button>
      </div>
    )
  }
  if (!url) return null
  const name = path.split(/[\\/]/).at(-1)
  const onError = () => {
    if (!renewExpired?.()) setFailedSource(url)
  }
  if (kind) return <MediaPlayer kind={kind} url={url} name={name} visible={visible} onError={onError} renewExpired={renewExpired} />
  return <ImageFileView key={path} url={url} name={name} onError={onError} />
}

function MediaPlayer({ kind, url, name, visible, onError, renewExpired }: {
  kind: 'audio' | 'video'
  url: string
  name?: string
  visible: boolean
  onError: () => void
  renewExpired?: () => boolean
}) {
  const player = useRef<HTMLMediaElement>(null)
  useLayoutEffect(() => {
    const media = player.current!
    // Changing a grant resets the element. Restore the playhead before loading metadata.
    const { currentTime, paused, ended } = media
    media.src = url
    if (currentTime) media.currentTime = currentTime
    if (!paused && !ended) void media.play().catch(() => {})
  }, [url])
  useEffect(() => {
    if (!visible) player.current?.pause()
  }, [visible])
  const controls = {
    ref: (element: HTMLMediaElement | null) => {
      player.current = element
    },
    'aria-label': name,
    controls: true,
    preload: 'metadata',
    // An expired range request can leave Chromium waiting without a media error.
    onSeeking: renewExpired,
    onWaiting: renewExpired,
    onError,
  } as const
  if (kind === 'video') return <video {...controls} playsInline className="block h-full w-full bg-black object-contain" />
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-4">
      <div className="flex max-w-full items-center gap-2 text-[14px] font-medium text-ink">
        <AudioLines size={18} className="shrink-0 text-ink-3" aria-hidden />
        <span className="truncate" title={name}>{name}</span>
      </div>
      <audio {...controls} className="w-full max-w-md" />
    </div>
  )
}
