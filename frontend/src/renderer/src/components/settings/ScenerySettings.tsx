import { Check } from 'lucide-react'
import { SceneryArt } from '@/components/home/scenery/SceneryArt'
import { Switch } from '@/components/ui/Switch'
import { useAppearance } from '@/lib/appearance'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { CLASSIC_SCENERIES, LIVE_SCENERIES, type Scenery } from '@/lib/scenery'

export function ScenerySettings() {
  const { settings, setAppearance } = useAppearance()
  const reduced = useReducedEffectsMotion()
  const playing = settings.animateScenery && !reduced

  function choice(scenery: Scenery) {
    const active = scenery === settings.scenery
    return (
      <label key={scenery} className="group min-w-0 cursor-pointer">
        <input
          className="peer sr-only"
          type="radio"
          name="scenery"
          value={scenery}
          checked={active}
          onChange={() => setAppearance({ scenery })}
        />
        <div className="overflow-hidden rounded-control bg-bg outline-1 -outline-offset-1 outline-border group-hover:outline-ink-3 peer-checked:outline-2 peer-checked:outline-offset-2 peer-checked:outline-primary peer-focus-visible:ring-4 peer-focus-visible:ring-primary/30">
          <SceneryArt scenery={scenery} preview animate={active && playing} />
        </div>
        <span className="mt-1.5 flex items-center justify-between px-0.5 text-[12px] text-ink-2 capitalize group-hover:text-ink peer-checked:font-medium peer-checked:text-primary">
          {scenery}
          {active && <Check aria-hidden size={14} />}
        </span>
      </label>
    )
  }

  return (
    <div className="border-t border-border px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-ink">Scenery</p>
        <div className="flex items-center gap-2 text-[12px] text-ink-2">
          Animate scenery
          <Switch
            checked={playing}
            disabled={reduced}
            aria-label="Animate scenery"
            onChange={(animateScenery) => setAppearance({ animateScenery })}
          />
        </div>
      </div>
      <p className="mt-0.5 text-[12px] text-ink-3">
        Shown below the composer in new threads.
        {reduced && (settings.effects ? ' Reduce Motion is on.' : ' Animated effects are off.')}
      </p>
      <div role="radiogroup" aria-label="Scenery" className="mt-3">
        <div className="grid grid-cols-2 gap-3 @lg:grid-cols-3">{LIVE_SCENERIES.map(choice)}</div>
        <p className="mt-3 mb-2 text-[12px] font-medium text-ink-2">Classic</p>
        <div className="grid grid-cols-2 gap-3 @lg:grid-cols-4">{CLASSIC_SCENERIES.map(choice)}</div>
      </div>
    </div>
  )
}
