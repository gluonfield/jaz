import { useSyncExternalStore } from 'react'
import { telemetry } from '@/lib/telemetry'

export function useTelemetryEnabled(): [boolean, (enabled: boolean) => void] {
  const preference = useSyncExternalStore(telemetry.subscribe, telemetry.preference, () => null)
  return [preference === true, telemetry.setEnabled]
}
