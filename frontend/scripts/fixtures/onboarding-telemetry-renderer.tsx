import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

Object.defineProperty(window, 'jaz', { value: { windowKind: 'main', apiBaseUrl: location.origin } })

const { Horizon } = await import('@/components/launch/Horizon')
const { OnboardingGate } = await import('@/components/onboarding/OnboardingGate')
const { GeneralSettings } = await import('@/components/settings/GeneralSettings')
const { keys } = await import('@/lib/query/keys')
const { telemetry } = await import('@/lib/telemetry')

const events: string[] = []
const fetchLocal = window.fetch.bind(window)
window.fetch = (input, init) => {
  if (input !== 'https://us.i.posthog.com/i/v0/e/') return fetchLocal(input, init)
  events.push(JSON.parse(String(init?.body)).event)
  return Promise.resolve(new Response(null, { status: 204 }))
}

const root = createRoot(document.body.appendChild(document.createElement('div')))

function check(condition: boolean, message: string) {
  if (!condition) throw new Error(`${message}. Events: ${events.join(', ')}. Screen: ${document.body.textContent}`)
}

function click(label: string) {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent === label || item.ariaLabel === label)
  if (!button || button.disabled) throw new Error(`Missing action ${label}`)
  flushSync(() => button.click())
}

function showing(text: string) {
  return document.body.textContent?.includes(text) === true
}

const completed = sessionStorage.getItem('completed') === 'true'
const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
client.setQueryData(keys.onboardingState, { completed })
client.setQueryData(keys.onboarding, { completed, acp: [] })
client.setQueryData(keys.bots, [])
telemetry.trackAppOpen()
flushSync(() => root.render(
  <QueryClientProvider client={client}>
    <Horizon>
      <OnboardingGate><GeneralSettings /></OnboardingGate>
    </Horizon>
  </QueryClientProvider>,
))

Object.assign(window, { consentChecks: {
  decline() {
    click('Get Started')
    telemetry.loopRunStarted()
    check(showing('Share usage data?') && events.length === 0, 'Ask before sending an event')
    click('Don’t share')
    telemetry.loopRunStarted()
    check(showing('Make it yours') && events.length === 0, 'Declining continues setup with telemetry off')
  },
  declined() {
    check(showing('Make it yours') && events.length === 0, 'Keep the saved decline across launches')
    localStorage.clear()
  },
  allow() {
    click('Get Started')
    click('Share usage data')
    check(showing('Make it yours') && events.join() === 'app_opened', 'Opting in records the first open')
    sessionStorage.setItem('completed', 'true')
  },
  settings() {
    const shareTelemetry = document.querySelector('[role="switch"][aria-label="Share telemetry"]')
    check(shareTelemetry?.getAttribute('aria-checked') === 'true', 'Settings reflects the saved opt-in')
    const experimental = document.querySelector('[role="checkbox"][aria-label="Experimental features"]')
    check(experimental?.getAttribute('aria-checked') === 'false', 'Experimental features default to off')
    click('Share telemetry')
    telemetry.loopRunStarted()
    check(events.join() === 'app_opened', 'Disabling in Settings stops capture')
    click('Share telemetry')
    telemetry.loopRunStarted()
    check(events.join() === 'app_opened,loop_run_started', 'Re-enabling resumes capture without duplicating the open event')

    const write = Storage.prototype.setItem
    Storage.prototype.setItem = () => { throw new DOMException('Storage full', 'QuotaExceededError') }
    try {
      click('Share telemetry')
      telemetry.loopRunStarted()
      check(events.length === 2, 'A failed opt-out write still stops capture in this renderer')
    } finally {
      Storage.prototype.setItem = write
    }
  },
} })
