import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FileReference } from '@shared/fileReader'
import { Button } from '@/components/ui/Button'
import { useSessionFileRawUrl } from '@/lib/hooks/useSessionFileRawUrl'

type MediaProps = { kind: 'image' | 'video'; visible: boolean }

export function SessionMediaFileView({ sessionId, file, cloudRunId, ...props }: MediaProps & {
  sessionId: string
  file: FileReference
  cloudRunId?: string
}) {
  const source = useSessionFileRawUrl(sessionId, file, cloudRunId)
  return <MediaFileView {...props} path={file.path} source={source} />
}

export function MediaFileView({ path, kind, source, visible }: MediaProps & {
  path: string
  source: ReturnType<typeof useSessionFileRawUrl> | (() => string)
}) {
  const { url, error, refetch, renewExpired } = typeof source === 'function' ? { url: source() } : source
  const [failedSource, setFailedSource] = useState<string>()
  if (error || (url && failedSource === url)) {
    return (
      <div className="flex items-center gap-2 px-3 py-4 text-[12px]">
        <p className="text-danger">{kind === 'video' ? 'Couldn’t play this video.' : 'Couldn’t open this image.'}</p>
        <Button size="sm" onClick={() => {
          setFailedSource(undefined)
          void refetch?.()
        }}>Retry</Button>
      </div>
    )
  }
  if (!url) return null
  const name = path.split(/[\\/]/).at(-1)
  const onError = () => {
    if (!renewExpired?.()) setFailedSource(url)
  }
  if (kind === 'video') return <VideoPlayer url={url} name={name} visible={visible} onError={onError} />
  return (
    <div className="flex h-full items-center justify-center p-4">
      <img src={url} alt={name} referrerPolicy="no-referrer" onError={onError}
        className="max-h-full max-w-full object-contain outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10" />
    </div>
  )
}

function VideoPlayer({ url, name, visible, onError }: {
  url: string
  name?: string
  visible: boolean
  onError: () => void
}) {
  const player = useRef<HTMLVideoElement>(null)
  useLayoutEffect(() => {
    const video = player.current!
    // Changing a grant resets the element. Restore the playhead before loading metadata.
    const { currentTime, paused, ended } = video
    video.src = url
    if (currentTime) video.currentTime = currentTime
    if (!paused && !ended) void video.play().catch(() => {})
  }, [url])
  useEffect(() => {
    if (!visible) player.current?.pause()
  }, [visible])
  return (
    <video ref={player} aria-label={name} controls playsInline preload="metadata" onError={onError}
      className="block h-full w-full bg-black object-contain" />
  )
}
