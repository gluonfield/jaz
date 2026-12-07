import type { VoiceProvider } from '@/lib/voice/provider'
import { queryOptions } from '@tanstack/react-query'
import type { VoiceMessage } from '@/lib/api/types'
import type { MessageContextInput } from '@/lib/messageContext'
import type { VoiceDiagnostic } from '@/lib/voice/diagnostics'
import { get, post, request } from '@/lib/api/client'
import { threadReadPath } from '@/lib/api/canonicalThreads'
import { cloudWorkspaceHeaders } from '@/lib/api/cloudScope'
import { keys } from '@/lib/query/keys'

export type { VoiceProvider } from '@/lib/voice/provider'

export interface VoiceSettings {
  agent: 'openai' | 'claude'
  provider: VoiceProvider
  voice: string
  voices: string[]
  providers: { id: VoiceProvider; label: string; available: boolean; reason?: string }[]
}

export async function getVoiceSettings(signal?: AbortSignal, workspaceID?: string): Promise<VoiceSettings> {
  const settings = await get<VoiceSettings>('/v1/settings/voice', { signal, headers: cloudWorkspaceHeaders(workspaceID) })
  if (settings.provider !== 'claude' || !window.jaz?.claudeVoice) {
    return settings
  }
  const local = await window.jaz.claudeVoice.status().catch((error: Error) => ({ available: false, reason: error.message }))
  return {
    ...settings,
    providers: settings.providers.map((provider) => provider.id === 'claude'
      ? { ...provider, available: local.available, reason: local.reason }
      : provider),
  }
}

export const voiceSettingsQuery = queryOptions({
  queryKey: keys.voiceSettings,
  queryFn: ({ signal }) => getVoiceSettings(signal),
})

export const voiceAvailableQuery = queryOptions({
  ...voiceSettingsQuery,
  select: (settings) => settings.providers.some((provider) => provider.id === settings.provider && provider.available),
})

export type VoiceSettingsInput = Pick<VoiceSettings, 'provider' | 'voice'>

export function updateVoiceSettings(settings: VoiceSettingsInput, workspaceID?: string): Promise<VoiceSettings> {
  return request('/v1/settings/voice', {
    method: 'PUT',
    headers: { ...cloudWorkspaceHeaders(workspaceID), 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent: settings.provider === 'claude' ? 'claude' : 'openai', ...settings }),
  }).then(() => getVoiceSettings(undefined, workspaceID))
}

export type VoiceConnectionResult =
  | { provider: 'claude'; instructions: string }
  | { provider: 'openai' | 'openai-api-key'; model: string; sdp: string }

export function connectVoice(sessionId: string, sdp: string, context: string, signal: AbortSignal): Promise<VoiceConnectionResult> {
  return post('/v1/voice/connect', { session_id: sessionId, sdp, context }, signal)
}

export function sendVoiceTask(sessionId: string, message: string, contexts: MessageContextInput[], signal: AbortSignal): Promise<void> {
  return post(threadReadPath(sessionId, '/agent/input', 'pagination'), { message, contexts }, signal)
}

export function saveVoiceTranscript(sessionId: string, messages: VoiceMessage[]): Promise<void> {
  return post(threadReadPath(sessionId, '/voice/transcript', 'pagination'), messages)
}

export function saveVoiceDiagnostics(sessionId: string, records: VoiceDiagnostic[]): Promise<void> {
  return post(threadReadPath(sessionId, '/voice/diagnostics', 'pagination'), records)
}
