import { type ReactNode, useState } from 'react'
import { PixelWordmark } from '@/components/home/PixelWordmark'
import { SceneryArt } from '@/components/home/scenery/SceneryArt'
import { useAppearance } from '@/lib/appearance'
import { DEFAULT_HOME_WORDMARK, effectiveHomeWordmark, isHomeLogoUrl } from '@/lib/homeWordmark'

function LogoImage({ url }: { url: string }) {
  const { settings } = useAppearance()
  const [failed, setFailed] = useState(false)
  if (failed) return <PixelWordmark text={DEFAULT_HOME_WORDMARK} />
  return (
    <img
      src={url}
      alt="Home logo"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`block max-h-full max-w-full object-contain ${settings.invertHomeLogoInLightMode ? 'invert' : ''} ${settings.invertHomeLogoInDarkMode ? 'dark:invert' : 'dark:invert-0'}`}
    />
  )
}

function HomeLogo() {
  const { settings } = useAppearance()
  const wordmark = effectiveHomeWordmark(settings.homeWordmark)
  return isHomeLogoUrl(wordmark) ? <LogoImage key={wordmark} url={wordmark} /> : <PixelWordmark text={wordmark} />
}

// The composer grows downward from where it rests: the space below it gives
// way first and the space above only once that runs out. Its region's basis
// is its resting height, so at rest the whole stack sits centred.
export function HomeStage({ setup, children }: { setup?: ReactNode; children: ReactNode }) {
  return (
    <div className="relative isolate flex h-full flex-col items-center overflow-hidden px-10 py-6 max-sm:px-4 [container-type:size]">
      <SceneryArt />
      <div aria-hidden className="flex-[0.7]" />
      <div className="flex w-full max-w-[768px] flex-col gap-[min(2.6cqh,24px)]">
        <div className="flex h-[clamp(64px,17cqh,136px)] items-center justify-center">
          <HomeLogo />
        </div>
        {setup}
      </div>
      <div className="w-full max-w-[768px] flex-[1.3_1_60px] pt-2">{children}</div>
    </div>
  )
}
