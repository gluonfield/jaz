import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { DitherTerrain } from '@/components/launch/DitherArt'
import { Switch } from '@/components/ui/Switch'
import { FONT_SCALES, MAX_RING_COLORS, SCENERIES, useAppearance } from '@/lib/appearance'
import { isHomeLogoUrl } from '@/lib/homeWordmark'
import { ColorThemeSettings } from './ColorThemeSettings'
import { FontPicker } from './FontPicker'
import { SettingsCard, SettingsHeader, SettingsRow as Row } from '@/components/settings/SettingsCard'

const SIZE_LABELS: Record<number, string> = {
  0.9: 'Small',
  1: 'Default',
  1.1: 'Large',
  1.25: 'Larger',
}

// Segmented control: a pill slides to the active size.
function FontSizeSwitcher({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const reduceMotion = useReducedMotion()
  return (
    <div
      role="radiogroup"
      aria-label="Font size"
      className="inline-flex items-center gap-1 rounded-full bg-surface-2 p-1 dark:bg-bg"
    >
      {FONT_SCALES.map((scale) => {
        const active = Math.abs(scale - value) < 0.001
        return (
          <button
            key={scale}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(scale)}
            className={`relative flex h-8 cursor-pointer items-center rounded-full px-2 text-[13px] transition-colors duration-150 @xs:px-3 ${
              active ? 'text-primary' : 'text-ink-3 hover:text-ink'
            }`}
          >
            {active ? (
              <motion.span
                layoutId="fontsize-pill"
                className="absolute inset-0 rounded-full bg-bg shadow-sm ring-1 ring-border/60 dark:bg-surface-2"
                transition={
                  reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 38 }
                }
              />
            ) : null}
            <span className="relative">{SIZE_LABELS[scale] ?? scale}</span>
          </button>
        )
      })}
    </div>
  )
}

const SWATCH = 'size-[26px] shrink-0 cursor-pointer rounded-full transition-transform duration-100 hover:scale-105 active:scale-95'
const SWATCH_ACTIVE = 'ring-2 ring-ink ring-offset-2 ring-offset-surface'
const SWATCH_IDLE = 'shadow-[0_0_1px_1px_rgb(0_0_0/0.1)]'

// The rainbow default, then the user's own colours: click one to recolour it,
// hover it to remove it.
function RingColors({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  return (
    <div className="flex items-center gap-2.5">
      <button
        type="button"
        aria-label="Default colors"
        aria-pressed={!value.length}
        title="Default"
        onClick={() => onChange([])}
        style={{ background: `conic-gradient(${[1, 2, 3, 4, 5, 1].map((i) => `var(--color-rainbow-${i})`)})` }}
        className={`${SWATCH} ${value.length ? SWATCH_IDLE : SWATCH_ACTIVE}`}
      />
      {value.map((color, i) => (
        <span key={i} className="group relative flex">
          <label style={{ background: color }} className={`${SWATCH} ${SWATCH_ACTIVE} relative overflow-hidden`}>
            <input
              type="color"
              value={color}
              aria-label={`Color ${i + 1}`}
              onChange={(event) => onChange(value.with(i, event.currentTarget.value))}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
            />
          </label>
          <button
            type="button"
            aria-label={`Remove color ${i + 1}`}
            onClick={() => onChange(value.toSpliced(i, 1))}
            className="absolute -right-1.5 -top-1.5 hidden size-4 cursor-pointer items-center justify-center rounded-full bg-ink text-[11px] leading-none text-bg group-focus-within:flex group-hover:flex"
          >
            ×
          </button>
        </span>
      ))}
      {value.length < MAX_RING_COLORS ? (
        <button
          type="button"
          aria-label="Add color"
          title="Add color"
          onClick={() => onChange([...value, '#6366f1'])}
          className={`${SWATCH} flex items-center justify-center bg-surface-2 text-[15px] leading-none text-ink-3 hover:text-ink`}
        >
          +
        </button>
      ) : null}
    </div>
  )
}

export function AppearanceSettings() {
  const { settings, setAppearance } = useAppearance()
  const [homeWordmark, setHomeWordmark] = useState(settings.homeWordmark)
  useEffect(() => setHomeWordmark(settings.homeWordmark), [settings.homeWordmark])

  return (
    <section>
      <SettingsHeader title="Appearance" />

      <SettingsCard className="mt-4 overflow-hidden">
        <Row
          title="Animated effects"
          description="The glow around the composer, shimmer dots and particle fields. Off swaps the glow for a calm border."
        >
          <Switch
            checked={settings.effects}
            onChange={(value) => setAppearance({ effects: value })}
            aria-label="Animated effects"
          />
        </Row>
        <Row
          title="Composer glow colors"
          description="The colors circling the composer while you type. Add up to five of your own."
        >
          <RingColors
            value={settings.composerRingColors}
            onChange={(value) => setAppearance({ composerRingColors: value })}
          />
        </Row>
        <Row title="Font size" description="Scales the whole interface up or down.">
          <FontSizeSwitcher
            value={settings.fontScale}
            onChange={(value) => setAppearance({ fontScale: value })}
          />
        </Row>
        <Row
          title="Wide layout"
          description="More width for messages, code and diffs instead of the narrow reading column."
        >
          <Switch
            checked={settings.wideLayout}
            onChange={(value) => setAppearance({ wideLayout: value })}
            aria-label="Wide layout"
          />
        </Row>
        <Row title="Model icons" description="Agent and model marks beside threads.">
          <Switch
            checked={settings.showModelIcons}
            onChange={(value) => setAppearance({ showModelIcons: value })}
            aria-label="Model icons"
          />
        </Row>
        <div className="border-t border-border px-3 py-2.5">
          <p className="text-[13px] font-medium text-ink">Scenery</p>
          <p className="mt-0.5 text-[12px] text-ink-3">The dithered scene on the launch and new-thread screens.</p>
          <div role="radiogroup" aria-label="Scenery" className="mt-2 grid grid-cols-2 gap-2 @xl:grid-cols-4">
            {SCENERIES.map((scenery) => {
              const active = scenery === settings.scenery
              return (
                <button
                  key={scenery}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setAppearance({ scenery })}
                  className={`cursor-pointer rounded-control p-1 text-left text-[12px] capitalize transition-colors duration-150 ${
                    active ? 'bg-surface-2 text-primary ring-1 ring-primary' : 'text-ink-3 hover:bg-surface-2 hover:text-ink'
                  }`}
                >
                  <DitherTerrain sky scenery={scenery} dot={1} className="h-[139px] rounded-control bg-bg" />
                  <span className="mt-1 block px-1">{scenery}</span>
                </button>
              )
            })}
          </div>
        </div>
        <Row
          title="Logo"
          description="A name for dithered text, or a direct image URL. Leave blank for “jaz”."
        >
          <input
            type="text"
            value={homeWordmark}
            placeholder="jaz"
            aria-label="Logo"
            onChange={(event) => {
              setHomeWordmark(event.currentTarget.value)
              setAppearance({ homeWordmark: event.currentTarget.value })
            }}
            className="h-8 w-72 max-w-full rounded-control bg-surface-2 px-2.5 text-[13px] text-ink outline-none ring-1 ring-border/60 placeholder:text-ink-3 focus:ring-primary"
          />
        </Row>
        {isHomeLogoUrl(settings.homeWordmark) ? (
          <>
            <Row title="Invert image in light mode" description="For white logos on transparent backgrounds.">
              <Switch
                checked={settings.invertHomeLogoInLightMode}
                onChange={(value) => setAppearance({ invertHomeLogoInLightMode: value })}
                aria-label="Invert image in light mode"
              />
            </Row>
            <Row title="Invert image in dark mode" description="For black logos on transparent backgrounds.">
              <Switch
                checked={settings.invertHomeLogoInDarkMode}
                onChange={(value) => setAppearance({ invertHomeLogoInDarkMode: value })}
                aria-label="Invert image in dark mode"
              />
            </Row>
          </>
        ) : null}
      </SettingsCard>

      <ColorThemeSettings />

      <div className="mt-6">
        <p className="text-sm font-medium text-ink">Fonts</p>
        <p className="mt-0.5 text-[13px] text-ink-2">
          Pick from the fonts installed on your system, or type any family name. Leave blank for the
          defaults.
        </p>
      </div>

      <SettingsCard className="mt-4 overflow-hidden">
        <Row title="Interface font" description="Used for the UI and prose.">
          <FontPicker
            value={settings.uiFont}
            placeholder="Inter"
            ariaLabel="Interface font"
            onChange={(value) => setAppearance({ uiFont: value })}
          />
        </Row>
        <Row title="Monospace font" description="Used for code, diffs, and the editor.">
          <FontPicker
            value={settings.monoFont}
            placeholder="JetBrains Mono"
            ariaLabel="Monospace font"
            monospaceOnly
            onChange={(value) => setAppearance({ monoFont: value })}
          />
        </Row>
      </SettingsCard>

      <div className="mt-6">
        <p className="text-sm font-medium text-ink">Transcript</p>
        <p className="mt-0.5 text-[13px] text-ink-2">How an agent&apos;s work shows up in the conversation.</p>
      </div>

      <SettingsCard className="mt-4 overflow-hidden">
        <Row
          title="Inline agent diffs"
          description="Show file edits as expanded red/green diffs in the conversation instead of collapsed under a menu."
        >
          <Switch
            checked={settings.inlineDiffs}
            onChange={(value) => setAppearance({ inlineDiffs: value })}
            aria-label="Inline agent diffs"
          />
        </Row>
        <Row
          title="Inline shell commands"
          description="Show shell commands the agent runs — the command and its output — expanded in the conversation instead of collapsed under a menu."
        >
          <Switch
            checked={settings.inlineShellCommands}
            onChange={(value) => setAppearance({ inlineShellCommands: value })}
            aria-label="Inline shell commands"
          />
        </Row>
      </SettingsCard>
    </section>
  )
}
