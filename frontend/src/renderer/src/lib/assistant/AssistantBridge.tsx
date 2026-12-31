import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useContext, useEffect, useRef } from 'react'
import { getPrimaryBot } from '@/lib/api/bots'
import { apiRequestRevision, isCloudApiSession } from '@/lib/api/client'
import { submitThreadTurn, newThreadRequestID } from '@/lib/api/canonicalThreads'
import { voiceSettingsQuery } from '@/lib/api/liveVoice'
import { waitForWorkspaceSelection } from '@/lib/cloudAccount'
import { clientRuntime } from '@/lib/clientRuntime'
import { useConnection } from '@/lib/connection'
import { startDictationMic, type DictationMicHandle } from '@/lib/dictationAudio'
import { keys } from '@/lib/query/keys'
import { useGlobalVoice } from '@/lib/voice/VoiceProvider'
import { useToast } from '@/components/ui/toast'
import { AssistantActions } from '@/lib/assistant/AssistantTriggers'
import { createAssistantController } from './controller'
import { getAssistantWakeMode } from './settings'

export function AssistantBridge() {
  const assistant = clientRuntime.assistant
  const queryClient = useQueryClient()
  const router = useRouter()
  const toast = useToast()
  const voice = useGlobalVoice()
  const { status: connectionStatus } = useConnection()

  const voiceRef = useRef(voice)
  voiceRef.current = voice
  const { revision, take } = useContext(AssistantActions)
  const scope = apiRequestRevision()

  const controllerRef = useRef<ReturnType<typeof createAssistantController> | null>(null)
  const micRef = useRef<{ id: string; handle: DictationMicHandle } | null>(null)
  const startingMicIdRef = useRef<string | null>(null)
  const stopMic = () => {
    startingMicIdRef.current = null
    micRef.current?.handle.stop()
    micRef.current = null
  }
  if (!controllerRef.current && assistant) {
    controllerRef.current = createAssistantController({
      getWakeMode: getAssistantWakeMode,
      isCloud: isCloudApiSession,
      getVoice: () => voiceRef.current,
      getDictation: () => {
        const api = window.jaz?.dictation
        if (!api) return undefined
        return {
          availability: () => api.availability(),
          start: async (id) => {
            stopMic()
            startingMicIdRef.current = id
            try {
              await api.start(id)
              if (startingMicIdRef.current !== id) {
                void api.cancel(id).catch(() => {})
                return
              }
              const handle = await startDictationMic({
                onSamples: (samples) => {
                  if (micRef.current?.id === id) api.audio(id, samples)
                },
                onLevel: (level) => {
                  if (micRef.current?.id === id) controllerRef.current?.handleDictationEvent(id, { type: 'level', level })
                },
              })
              if (startingMicIdRef.current !== id) {
                handle.stop()
                return
              }
              micRef.current = { id, handle }
            } catch (error) {
              if (startingMicIdRef.current === id) {
                startingMicIdRef.current = null
                void api.cancel(id).catch(() => {})
              }
              throw error
            }
          },
          stop: async (id) => {
            if (startingMicIdRef.current === id || micRef.current?.id === id) {
              startingMicIdRef.current = null
              micRef.current?.handle.stop(true)
              micRef.current = null
            }
            await api.stop(id)
          },
          cancel: async (id) => {
            if (startingMicIdRef.current === id || micRef.current?.id === id) {
              startingMicIdRef.current = null
              micRef.current?.handle.stop(false)
              micRef.current = null
            }
            await api.cancel(id)
          },
        }
      },
      resolvePrimaryBot: getPrimaryBot,
      isVoiceAvailable: async () => {
        const settings = await queryClient.ensureQueryData(voiceSettingsQuery)
        return settings.providers.some((provider) => provider.id === settings.provider && provider.available)
      },
      sendBotMessage: async (botId, text) => {
        await submitThreadTurn(botId, { text, client_request_id: newThreadRequestID() })
        void queryClient.invalidateQueries({ queryKey: keys.sessionMessages(botId) })
        void queryClient.invalidateQueries({ queryKey: keys.bots })
        void queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
      },
      focusMain: () => assistant.focusMain(),
      openRoute: (path) => router.history.push(path),
      toast: (message, tone) => toast(message, tone),
      publish: (state) => assistant.publishQuickDictate(state),
    })
  }

  useEffect(() => {
    const controller = controllerRef.current
    if (!assistant || !controller) return
    const offCommand = assistant.onQuickDictateCommand((command) => {
      if (command.type !== 'hover') controller.handlePillCommand(command.type)
    })
    const offDictation = window.jaz?.dictation?.onEvent((id, event) => {
      if (event.type === 'complete' || event.type === 'error') {
        if (micRef.current?.id === id) stopMic()
      }
      controller.handleDictationEvent(id, event)
    })
    return () => {
      offCommand()
      offDictation?.()
      stopMic()
      controller.cancel(true)
    }
  }, [assistant])

  useEffect(() => {
    if (connectionStatus !== 'connected') return
    let current = true
    void waitForWorkspaceSelection().then(() => {
      if (!current || scope !== apiRequestRevision()) return
      const action = take()
      if (action) void controllerRef.current?.handleAction(action)
    })
    return () => { current = false }
  }, [connectionStatus, revision, scope, take])

  return null
}
