import { type ReactNode, useState } from 'react'
import { SceneryArt } from '@/components/home/scenery/SceneryArt'
import { DitherWordmark } from '@/components/launch/DitherArt'
import { useAppearance } from '@/lib/appearance'
import { DEFAULT_HOME_WORDMARK, effectiveHomeWordmark, isHomeLogoUrl } from '@/lib/homeWordmark'

const HOME_WIDTH = 640

function HomeLogo({ value, invertInLightMode, invertInDarkMode }: {
  value: string
  invertInLightMode: boolean
  invertInDarkMode: boolean
}) {
  const url = isHomeLogoUrl(value) ? value : null
  const [failed, setFailed] = useState(false)
  return (
    <div className="flex h-[clamp(64px,28cqh-48px,192px)] items-center justify-center [&>canvas]:max-h-full [&>canvas]:object-contain">
      {url && !failed ? (
        <img
          src={url}
          alt="Home logo"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className={`block max-h-full max-w-full object-contain ${invertInLightMode ? 'invert' : ''} ${invertInDarkMode ? 'dark:invert' : 'dark:invert-0'}`}
        />
      ) : (
        <DitherWordmark text={url ? DEFAULT_HOME_WORDMARK : value} maxWidth={HOME_WIDTH} />
      )}
    </div>
  )
}

export function HomeStage({ children, preview = false }: { children: ReactNode; preview?: boolean }) {
  const { settings } = useAppearance()
  const wordmark = effectiveHomeWordmark(settings.homeWordmark)

  return (
    <div className="relative isolate flex h-full flex-col overflow-hidden [container-type:size]">
      <div className={`flex flex-1 items-center justify-center px-10 py-[min(3cqh,32px)] max-sm:px-4 ${preview ? 'mt-[52px]' : ''}`}>
        <div className="flex w-full flex-col gap-[min(3.5cqh,32px)]" style={{ maxWidth: HOME_WIDTH }}>
          <HomeLogo
            key={wordmark}
            value={wordmark}
            invertInLightMode={settings.invertHomeLogoInLightMode}
            invertInDarkMode={settings.invertHomeLogoInDarkMode}
          />
          {children}
        </div>
      </div>
      <SceneryArt reserveSpace={preview} />
    </div>
  )
}
