import { Check, CircleSlash } from 'lucide-react'
import { SceneCanvas } from '@/components/home/scenery/SceneryArt'
import { useAppearance } from '@/lib/appearance'
import { SCENERIES } from '@/lib/scenery'

export function SceneryPicker() {
  const { settings, setAppearance } = useAppearance()
  return (
    <div className="@container">
      <div role="radiogroup" aria-label="Scenery" className="flex flex-wrap justify-center gap-2.5">
        {SCENERIES.map((scenery) => (
          <label key={scenery} className="group relative min-w-0 basis-[calc((100%-30px)/4)] cursor-pointer @lg:flex-1">
            <input
              className="peer sr-only"
              type="radio"
              name="scenery"
              value={scenery}
              checked={settings.scenery === scenery}
              onChange={() => setAppearance({ scenery })}
            />
            <div className="relative grid aspect-[2/1] place-items-center overflow-hidden rounded-control bg-bg text-ink-3 outline-1 -outline-offset-1 outline-border transition-[scale,outline-color] duration-150 group-hover:outline-ink-3 motion-safe:group-active:scale-[0.97] peer-checked:outline-2 peer-checked:outline-offset-2 peer-checked:outline-primary peer-focus-visible:ring-4 peer-focus-visible:ring-primary/40 @lg:aspect-[8/5]">
              {scenery === 'blank' ? <CircleSlash size={16} aria-hidden /> : <SceneCanvas scenery={scenery} preview />}
              {settings.scenery === scenery && (
                <span className="absolute right-1 top-1 grid size-3.5 place-items-center rounded-full bg-primary text-on-primary">
                  <Check aria-hidden size={10} strokeWidth={3} />
                </span>
              )}
            </div>
            <span className="mt-1.5 block text-center text-[12px] text-ink-2 capitalize transition-colors group-hover:text-ink peer-checked:font-medium peer-checked:text-primary">
              {scenery}
            </span>
          </label>
        ))}
      </div>
    </div>
  )
}
