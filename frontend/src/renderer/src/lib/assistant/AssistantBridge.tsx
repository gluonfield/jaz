import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useContext, useEffect, useRef } from 'react'
import { getPrimaryBot } from '@/lib/api/bots'
import { apiRequestRevision, isCloudApiSession, post } from '@/lib/api/client'
import { submitThreadTurn, newThreadRequestID } from '@/lib/api/canonicalThreads'
import { voiceSettingsQuery } from '@/lib/api/liveVoice'
import { waitForWorkspaceSelection } from '@/lib/cloudAccount'
import { clientRuntime } from '@/lib/clientRuntime'
import { useConnection } from '@/lib/connection'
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
  if (!controllerRef.current && assistant) {
    controllerRef.current = createAssistantController({
      getWakeMode: getAssistantWakeMode,
      isCloud: isCloudApiSession,
      getVoice: () => voiceRef.current,
      getDictation: () => window.jaz?.dictation,
      resolvePrimaryBot: getPrimaryBot,
      isVoiceAvailable: async () => {
        const settings = await queryClient.ensureQueryData(voiceSettingsQuery)
        return settings.providers.some((provider) => provider.id === settings.provider && provider.available)
      },
      sendBotMessage: async (botId, text) => {
        if (isCloudApiSession()) {
          await submitThreadTurn(botId, { text, client_request_id: newThreadRequestID() })
        } else {
          await post(`/v1/sessions/${botId}/agent/input`, { message: text })
        }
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
    const offDictation = window.jaz?.dictation?.onEvent((id, event) => controller.handleDictationEvent(id, event))
    return () => {
      offCommand()
      offDictation?.()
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
