import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { documentFormat } from '@shared/fileReader'
import { Button } from '@/components/ui/Button'

export function MediaFileView({ path, url, visible = true, error, refetch, renewExpired }: {
  path: string
  url?: string
  visible?: boolean
  error?: Error | null
  refetch?: () => void
  renewExpired?: () => boolean
}) {
  const video = documentFormat(path) === 'video'
  const player = useRef<HTMLVideoElement>(null)
  const playback = useRef({ time: 0, playing: false })
  const [failedSource, setFailedSource] = useState('')
  const name = path.split(/[\\/]/).at(-1)
  useEffect(() => {
    if (!visible) player.current?.pause()
  }, [visible])
  const onError = () => {
    if (!renewExpired?.()) setFailedSource(url ?? '')
  }
  if (error || failedSource === url) {
    return <div className="flex items-center gap-2 px-3 py-4 text-[12px]">
      <p className="text-danger">{video ? 'Couldn’t play this video.' : 'Couldn’t open this image.'}</p>
      <Button size="sm" onClick={() => {
        setFailedSource('')
        void refetch?.()
      }}>Retry</Button>
    </div>
  }
  if (video) {
    // Renewing a file grant changes src. Ignore the reset events from the old source.
    const remember = ({ currentTarget }: SyntheticEvent<HTMLVideoElement>) => {
      if (!currentTarget.readyState || currentTarget.error) return
      playback.current = { time: currentTarget.currentTime, playing: !currentTarget.paused }
    }
    return (
      <video ref={player} src={url} aria-label={name} controls playsInline preload="metadata" onError={onError}
        onTimeUpdate={remember} onPlay={remember} onPause={remember} onSeeking={remember}
        onLoadedMetadata={({ currentTarget }) => {
          const { time, playing } = playback.current
          if (time) currentTarget.currentTime = time
          if (playing && visible) void currentTarget.play().catch(() => {})
        }}
        className="block h-full w-full bg-black object-contain" />
    )
  }
  return (
    <div className="flex h-full items-center justify-center p-4">
      <img src={url} alt={name} referrerPolicy="no-referrer" onError={onError}
        className="max-h-full max-w-full object-contain outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10" />
    </div>
  )
}
