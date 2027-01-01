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

// The 120px basis includes the 48px composer, its 8px gap and 64px of extra
// space below the stack. Typing uses the space below before the logo moves.
export function HomeStage({ setup, children }: { setup?: ReactNode; children: ReactNode }) {
  return (
    <div className="relative isolate flex h-full flex-col items-center overflow-hidden py-6 [container-type:size]">
      <SceneryArt />
      <div aria-hidden className="grow" />
      <div className="flex new-thread-column flex-col gap-[min(2.6cqh,24px)]">
        <div className="flex h-[clamp(64px,17cqh,136px)] items-center justify-center">
          <HomeLogo />
        </div>
        {setup}
      </div>
      <div className="new-thread-column grow basis-30 pt-2">{children}</div>
    </div>
  )
}
