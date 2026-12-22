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

function open(completed = false) {
  flushSync(() => root.render(null))
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(keys.onboardingState, { completed })
  client.setQueryData(keys.onboarding, { completed, acp: [] })
  client.setQueryData(keys.bots, [])
  telemetry.appOpened()
  flushSync(() => root.render(
    <QueryClientProvider client={client}>
      <Horizon>
        <OnboardingGate><GeneralSettings /></OnboardingGate>
      </Horizon>
    </QueryClientProvider>,
  ))
}

function showing(text: string) {
  return document.body.textContent?.includes(text) === true
}

Object.assign(window, { scenario() {
  open()
  click('Get Started')
  check(showing('Share usage data?') && events.length === 0, 'Ask before sending an event')
  click('Don’t share')
  telemetry.loopRunStarted()
  check(showing('Make it yours') && events.length === 0, 'Declining continues setup with telemetry off')
  open()
  check(showing('Make it yours') && !showing('Share usage data?') && events.length === 0, 'Keep the saved decline across launches')

  localStorage.clear()
  open()
  click('Get Started')
  click('Share usage data')
  check(showing('Make it yours') && events.join() === 'app_opened', 'Opting in records the first open')
  open()
  check(showing('Make it yours') && !showing('Share usage data?') && events.join() === 'app_opened,app_opened', 'Keep the saved opt-in across launches')

  open(true)
  check(document.querySelector('[role="switch"][aria-label="Share telemetry"]')?.getAttribute('aria-checked') === 'true', 'Settings reflects onboarding consent')
  check(!showing('Enable experimental features'), 'General Settings has no experimental toggle')
  click('Share telemetry')
  const sent = events.length
  telemetry.loopRunStarted()
  check(events.length === sent, 'Disabling in Settings stops capture')
  click('Share telemetry')
  telemetry.loopRunStarted()
  check(events.at(-1) === 'loop_run_started' && events.length === sent + 1, 'Enabling in Settings resumes capture')
  return true
} })
