import { useSyncExternalStore } from 'react'
import { telemetry } from '@/lib/telemetry'

export function useTelemetryPreference(): boolean | null {
  return useSyncExternalStore(telemetry.subscribe, telemetry.preference, () => null)
}
