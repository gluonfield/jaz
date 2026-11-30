import type {} from './renderer'
import '@/styles/globals.css'
import { exerciseChatHistory } from './chat-history'
import { exerciseBotWelcome } from './bot-welcome'
import { exerciseTranscriptMediaScrollAndRefresh } from './transcript-media-scroll'

async function run() {
  await exerciseChatHistory()
  await exerciseBotWelcome()
  await exerciseTranscriptMediaScrollAndRefresh()
  window.smoke.result({ ok: true, checks: ['development StrictMode artifact live/reload/replay/prompt/error rendering; paged and live bot history; human sends retained; stale session refresh cannot erase acknowledged queue; queue removal, drain and metadata/history refresh; switch-away-and-back refresh, zero phantom maps, and zero-jump media scroll anchoring'] })
}

void run().catch((error) => window.smoke.result({ ok: false, error: String(error) }))
