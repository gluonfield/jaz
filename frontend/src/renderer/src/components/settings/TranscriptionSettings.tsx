import { useEffect, useMemo, useState } from 'react'
import { Download, Trash2, Check } from 'lucide-react'
import type { DictationModelsState } from '@shared/dictation'
import {
  DEFAULT_TINYASR_PACK_ID,
  TINYASR_PACKS,
  findTinyASRPack,
  formatPackSize,
} from '@shared/tinyasrCatalog'
import { SettingsCard, SettingsHeader, SettingsRow } from '@/components/settings/SettingsCard'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'

const LANGUAGE_NAMES: Record<string, string> = {
  af: 'Afrikaans', am: 'Amharic', ar: 'Arabic', as: 'Assamese', az: 'Azerbaijani',
  ba: 'Bashkir', be: 'Belarusian', bg: 'Bulgarian', bn: 'Bengali', bs: 'Bosnian',
  cs: 'Czech', da: 'Danish', de: 'German', el: 'Greek', en: 'English', es: 'Spanish',
  et: 'Estonian', fa: 'Persian', fi: 'Finnish', fr: 'French', gu: 'Gujarati',
  he: 'Hebrew', hi: 'Hindi', hr: 'Croatian', hu: 'Hungarian', hy: 'Armenian',
  id: 'Indonesian', is: 'Icelandic', it: 'Italian', ja: 'Japanese', ka: 'Georgian',
  kk: 'Kazakh', km: 'Khmer', kn: 'Kannada', ko: 'Korean', ku: 'Kurdish',
  ky: 'Kyrgyz', lo: 'Lao', lt: 'Lithuanian', lv: 'Latvian', mk: 'Macedonian',
  ml: 'Malayalam', mn: 'Mongolian', mr: 'Marathi', ms: 'Malay', my: 'Burmese',
  nl: 'Dutch', no: 'Norwegian', or: 'Odia', pa: 'Punjabi', pl: 'Polish',
  pt: 'Portuguese', ro: 'Romanian', ru: 'Russian', si: 'Sinhala', sk: 'Slovak',
  sl: 'Slovenian', sq: 'Albanian', sr: 'Serbian', sv: 'Swedish', ta: 'Tamil',
  te: 'Telugu', tg: 'Tajik', th: 'Thai', tk: 'Turkmen', tr: 'Turkish',
  tt: 'Tatar', uk: 'Ukrainian', ur: 'Urdu', uz: 'Uzbek', vi: 'Vietnamese',
  yue: 'Cantonese', zh: 'Chinese',
}

function langLabel(code: string): string {
  return LANGUAGE_NAMES[code] ?? code.toUpperCase()
}

export function TranscriptionSettings() {
  const api = typeof window === 'undefined' ? undefined : window.jaz?.dictation
  const [state, setState] = useState<DictationModelsState | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!api) return
    let mounted = true
    void api.modelsState().then((next) => {
      if (mounted) setState(next)
    }).catch((err) => {
      if (mounted) setError(err instanceof Error ? err.message : 'Could not load transcription models.')
    })
    const unsub = api.onModelsState((next) => {
      if (mounted) setState(next)
    })
    return () => {
      mounted = false
      unsub()
    }
  }, [api])

  const selectedPack = useMemo(
    () => findTinyASRPack(state?.selectedPackId ?? DEFAULT_TINYASR_PACK_ID) ?? TINYASR_PACKS[0],
    [state?.selectedPackId],
  )

  const filteredPacks = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return TINYASR_PACKS
    return TINYASR_PACKS.filter((pack) =>
      pack.label.toLowerCase().includes(q)
      || pack.id.toLowerCase().includes(q)
      || pack.languages.some((code) => langLabel(code).toLowerCase().includes(q)),
    )
  }, [query])

  const run = async (action: () => Promise<DictationModelsState>) => {
    setError('')
    try {
      const next = await action()
      setState(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.')
    }
  }

  return (
    <section>
      <SettingsHeader
        title="Transcription"
        description="On-device dictation powered by TinyASR (Apache-2.0). Audio stays on this computer and models unload when idle."
      />

      {!api ? (
        <SettingsCard className="mt-4">
          <div className="px-3 py-3 text-[13px] text-ink-2">
            On-device TinyASR dictation is available in the Jaz desktop app.
          </div>
        </SettingsCard>
      ) : (
        <>
          <SettingsCard className="mt-4">
            <SettingsRow
              title="Active language pack"
              description={`${selectedPack.label} · ${formatPackSize(selectedPack.asset.bytes)} download · 0 MB RAM when idle.`}
            >
              <Select
                aria-label="Dictation language"
                value={state?.selectedLang ?? selectedPack.defaultLang}
                disabled={!state || !state.installedPackIds.includes(selectedPack.id)}
                options={selectedPack.languages.map((code) => ({
                  value: code,
                  label: langLabel(code),
                }))}
                onChange={(lang) => {
                  void run(() => api.selectPack(selectedPack.id, lang))
                }}
              />
            </SettingsRow>
            {error || state?.error ? (
              <p role="alert" className="border-t border-border px-3 py-2.5 text-[12px] text-danger">
                {error || state?.error}
              </p>
            ) : null}
          </SettingsCard>

          <div className="mt-6 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-medium text-ink">Language packs</h3>
              <p className="text-[12px] text-ink-2">
                Download only the packs you need. Verified with SHA-256 before installation.
              </p>
            </div>
            <Input
              aria-label="Filter language packs"
              placeholder="Filter languages…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="w-48"
            />
          </div>

          <SettingsCard className="mt-3">
            {filteredPacks.map((pack, index) => {
              const installed = state?.installedPackIds.includes(pack.id) ?? false
              const selected = state?.selectedPackId === pack.id
              const downloading = state?.downloadingPackId === pack.id
              const busy = Boolean(state?.downloadingPackId)
              const pct = downloading ? Math.round((state?.downloadProgress ?? 0) * 100) : 0
              return (
                <div
                  key={pack.id}
                  className={`flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 ${index > 0 ? 'border-t border-border' : ''}`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[13px] text-ink">
                      <span className="truncate font-medium">{pack.label}</span>
                      {pack.id === DEFAULT_TINYASR_PACK_ID ? (
                        <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-2">Default</span>
                      ) : null}
                      {selected && installed ? (
                        <span className="inline-flex items-center gap-1 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink">
                          <Check size={11} /> Active
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[12px] text-ink-2">
                      {formatPackSize(pack.asset.bytes)} · {pack.languages.map(langLabel).join(', ')}
                    </p>
                    {downloading ? (
                      <div className="mt-1.5 h-1.5 w-48 overflow-hidden rounded-full bg-surface-2">
                        <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {downloading ? (
                      <span className="text-[12px] text-ink-2">{pct}%</span>
                    ) : installed ? (
                      <>
                        {!selected ? (
                          <Button size="sm" onClick={() => void run(() => api.selectPack(pack.id))}>
                            Use
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Remove ${pack.label}`}
                          disabled={busy}
                          onClick={() => void run(() => api.removePack(pack.id))}
                        >
                          <Trash2 size={14} />
                          Remove
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => void run(() => api.downloadPack(pack.id))}
                      >
                        <Download size={14} />
                        Download
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </SettingsCard>

          <p className="mt-4 text-[12px] text-ink-2">
            Engine: Telegram TinyASR (Apache-2.0) · VAD: Silero VAD (MIT). Biased with curated technical vocabulary.
          </p>
        </>
      )}
    </section>
  )
}
