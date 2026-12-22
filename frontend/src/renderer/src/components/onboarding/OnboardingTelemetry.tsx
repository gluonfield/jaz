import { HorizonBelow } from '@/components/launch/Horizon'
import { Button } from '@/components/ui/Button'

export function OnboardingTelemetry({ onChoose }: { onChoose: (enabled: boolean) => void }) {
  return (
    <HorizonBelow>
      <h1 className="text-[18px] font-semibold text-ink">Share usage data?</h1>
      <p className="mt-3 text-center text-[13px] text-ink-2">
        Help improve Jaz by sharing basic usage events, such as app opens, with PostHog.
        This excludes prompts, transcripts, file names, paths, recordings and browsing activity.
      </p>
      <div className="mt-5 flex gap-2">
        <Button variant="soft" size="lg" onClick={() => onChoose(false)}>Don’t share</Button>
        <Button variant="soft" size="lg" onClick={() => onChoose(true)}>Share usage data</Button>
      </div>
      <p className="mt-3 text-[12px] text-ink-3">Change this anytime in Settings → General.</p>
    </HorizonBelow>
  )
}
