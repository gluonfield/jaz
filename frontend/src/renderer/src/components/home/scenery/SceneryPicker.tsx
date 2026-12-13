import { Check } from 'lucide-react'
import { SceneryArt } from '@/components/home/scenery/SceneryArt'
import { useAppearance } from '@/lib/appearance'
import { SCENERIES } from '@/lib/scenery'

export function SceneryPicker() {
  const { settings, setAppearance } = useAppearance()
  return (
    <div className="@container">
      <p className="text-[12px] text-ink-2">Shown below the composer in new threads.</p>
      <div role="radiogroup" aria-label="Scenery" className="mt-3 grid grid-cols-2 gap-3 @xs:grid-cols-3">
        {SCENERIES.map((scenery) => {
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
                <SceneryArt preview={scenery} />
              </div>
              <span className="mt-1.5 flex items-center justify-between px-0.5 text-[12px] text-ink-2 capitalize group-hover:text-ink peer-checked:font-medium peer-checked:text-primary">
                {scenery}
                {active && <Check aria-hidden size={14} />}
              </span>
            </label>
          )
        })}
      </div>
    </div>
  )
}
