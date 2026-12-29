import type { SideBrowser } from '@/lib/sideBrowser'
import type { PreviewWebviewElement } from '@/components/session/previewWebview'

export async function exerciseGooglePasskeys(browser: SideBrowser): Promise<void> {
  const hybrid = window.smoke.hybrid
  const challenge = '/v3/signin/challenge/pk/presend'
  const google = 'https://accounts.google.com'
  const other = 'https://passkey-site.example.test'
  const mac = /Mac/.test(navigator.platform)
  const opened = await window.smoke.openedURLs()
  const evaluate = async <T>(expression: string): Promise<T> => {
    const result = await browser.call({ method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }) as { result: { value: T } }
    return result.result.value
  }
  const waitFor = async (check: () => boolean, description: string): Promise<void> => {
    const deadline = Date.now() + 5000
    while (!check()) {
      if (Date.now() >= deadline) {
        throw new Error(description)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const navigate = async (url: string, title = 'Address probe'): Promise<void> => {
    await browser.call({ method: 'Jaz.open', params: { url } })
    const view = document.querySelector<PreviewWebviewElement>('webview')!
    await waitFor(
      () => view.getURL() === url && view.getTitle() === title && !document.querySelector('.animate-spin'),
      `Passkey fixture did not finish navigating to ${url}`,
    )
  }
  const notice = () => document.querySelector<HTMLElement>('[role="status"]')
  await window.smoke.navigationProbe(true)
  try {
    // 1. Google challenge URLs and lookalikes: notice visibility, click-only sanitized external restart.
    for (const [url, restart] of [
      [google + challenge + '?cloud-fixture&TL=fixture#state', 'https://console.cloud.google.com/'],
      [google + challenge + '?TL=fixture', 'https://accounts.google.com/'],
      [google + '/v3/signin/challenge/sk?TL=fixture', 'https://accounts.google.com/'],
      [google + '/signin/v2/challenge/pk?TL=fixture', 'https://accounts.google.com/'],
      [google + '/v3/signin/challenge/pwd/presend', ''],
      ['https://accounts.google.com.example.test' + challenge, ''],
      ['http://accounts.google.com' + challenge, ''],
    ]) {
      const title = url.includes('cloud-fixture') ? 'Google Cloud Platform' : 'Address probe'
      await navigate(url, title)
      const handoff = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === 'Open & Import Cookies')
      const openExternal = document.querySelector<HTMLButtonElement>('button[aria-label="Open in Browser"]')
      if (Boolean(handoff) !== Boolean(mac && !hybrid && restart) || !openExternal) {
        throw new Error(`Incorrect passkey handoff action at ${url}`)
      }
      if (JSON.stringify(await window.smoke.openedURLs()) !== JSON.stringify(opened)) {
        throw new Error('Restarts must wait for a click')
      }
      if (restart && document.querySelector('[aria-label="Open on phone"]')) {
        throw new Error('A page URL QR was offered as a passkey method')
      }
      if (handoff && !notice()?.textContent?.includes('Try another way')) throw new Error('Missing in-place sign-in help')
      if (handoff && url.includes('cloud-fixture')) await window.smoke.capture('passkey-options')
      const button = handoff ?? openExternal
      button.click()
      opened.push(restart || url)
      if (JSON.stringify(await window.smoke.openedURLs()) !== JSON.stringify(opened)) {
        throw new Error('The browser action opened the wrong URL')
      }
      if (restart) {
        await waitFor(() => Boolean(notice()?.textContent?.includes(new URL(restart).host)), 'Missing return and import instructions')
        document.querySelector<HTMLButtonElement>('[aria-label="Dismiss passkey notice"]')!.click()
        await waitFor(() => !notice(), 'Import instructions remained after dismissal')
      }
    }

    if (!mac) {
      return
    }

    // 2. Arbitrary HTTPS site: truthful WebAuthn capabilities and silent background mediation.
    await navigate(other + '/login?state=private#secret')
    if (notice()) {
      throw new Error('Passkey notice appeared before any WebAuthn request on an ordinary page')
    }
    const probe = await evaluate<{
      cma: boolean
      uvpaa: boolean
      caps: Record<string, boolean>
      conditionalErr: string
      immediateErr: string
      abortedErr: string
      nonPublicKey: string
      usbKeyErr: string
      hintKeyErr: string
      crossPlatformCreateErr: string
    }>(`(async () => {
      const ch = new Uint8Array(32)
      const fail = async (opts) => {
        try {
          const result = await navigator.credentials.get(opts)
          return result === null ? 'null' : 'resolved'
        } catch (err) {
          return err.name
        }
      }
      const abort = new AbortController()
      abort.abort()
      const timed = (fn) => {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 120)
        return fn(ctrl.signal).then(() => 'resolved', (err) => err.name).finally(() => clearTimeout(timer))
      }
      return {
        cma: await PublicKeyCredential.isConditionalMediationAvailable(),
        uvpaa: await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
        caps: await PublicKeyCredential.getClientCapabilities(),
        conditionalErr: await fail({ mediation: 'conditional', publicKey: { challenge: ch, rpId: location.hostname } }),
        immediateErr: await fail({ mediation: 'immediate', publicKey: { challenge: ch, rpId: location.hostname } }),
        abortedErr: await fail({ signal: abort.signal, publicKey: { challenge: ch, rpId: location.hostname } }),
        nonPublicKey: await fail({}),
        usbKeyErr: await timed((signal) => navigator.credentials.get({
          signal,
          publicKey: { challenge: ch, rpId: location.hostname, allowCredentials: [{ type: 'public-key', id: new Uint8Array(16), transports: ['usb'] }] },
        })),
        hintKeyErr: await timed((signal) => navigator.credentials.get({
          signal,
          publicKey: { challenge: ch, rpId: location.hostname, hints: ['security-key'] },
        })),
        crossPlatformCreateErr: await timed((signal) => navigator.credentials.create({
          signal,
          publicKey: {
            challenge: ch,
            rp: { name: 'Fixture', id: location.hostname },
            user: { id: new Uint8Array(16), name: 'user', displayName: 'User' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            authenticatorSelection: { authenticatorAttachment: 'cross-platform' },
          },
        })),
      }
    })()`)
    if (
      probe.cma || probe.uvpaa
      || probe.caps.userVerifyingPlatformAuthenticator
      || (!hybrid && probe.caps.hybridTransport)
      || probe.caps.passkeyPlatformAuthenticator !== probe.caps.hybridTransport
      || probe.caps.conditionalGet || probe.caps.conditionalCreate || probe.caps.immediateGet
    ) {
      throw new Error(`WebAuthn capabilities still over-report unsupported passkeys: ${JSON.stringify(probe)}`)
    }
    if (
      probe.conditionalErr !== 'NotSupportedError'
      || probe.immediateErr !== 'NotAllowedError'
      || probe.abortedErr !== 'AbortError'
      || probe.nonPublicKey !== 'NotSupportedError'
      || probe.usbKeyErr !== 'AbortError'
      || probe.hintKeyErr !== 'AbortError'
      || probe.crossPlatformCreateErr !== 'AbortError'
    ) {
      throw new Error(`Unexpected passkey filter behavior: ${JSON.stringify(probe)}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (notice()) {
      throw new Error('Silent, non-publicKey, and explicit security-key requests must not show the passkey notice')
    }

    for (const [choice, expected] of [
      ...(hybrid ? [
        ['account-pending', 'dismissed'],
        ['qr-crash', 'cancelled'],
        ['qr-cancel', 'cancelled'],
        ['qr-complete', 'finished'],
        ['qr-account', 'finished'],
        ['qr-off', 'cancelled'],
        ['qr-recover', 'finished'],
        ['qr-navigate', 'navigated'],
      ] : [['account-first', 'TimeoutError']]),
      ['cancel', hybrid ? 'cancelled' : 'NotAllowedError'],
      ['navigate', 'navigated'],
      ['browser', hybrid ? 'cancelled' : 'NotAllowedError'],
    ]) {
      const url = google + '/v3/signin/challenge/sk?TL=fixture&popup-passkey=' + choice
      const result = await evaluate<string>(`new Promise((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), 4000)
        window.addEventListener('message', (event) => {
          clearTimeout(timer)
          event.source.close()
          resolve(event.data)
        }, { once: true })
        window.open(${JSON.stringify(url)}, '_blank', 'width=500,height=600')
      })`)
      if (result !== expected) {
        throw new Error(`Popup recovery (${choice}): ${result}`)
      }
      if (choice === 'browser') opened.push(other + '/')
      else if (notice()) throw new Error('Cancelled popup offered cookie import')
      if (JSON.stringify(await window.smoke.openedURLs()) !== JSON.stringify(opened)) {
        throw new Error(`Unexpected external sign-in for ${choice}`)
      }
    }
    await waitFor(() => Boolean(notice()), 'The opener tab did not offer cookie import')
    if (!notice()!.textContent?.includes(new URL(other).host)) throw new Error('Recovery lost the original site')
    await window.smoke.capture('passkey-return')
    const importCookies = [...notice()!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Import cookies')
    if (!importCookies) throw new Error('Missing cookie import action')
    importCookies.click()
    await waitFor(() => Boolean(document.querySelector('[role="dialog"]')), 'Profile import dialog did not open')
    const passwords = document.querySelector('[aria-label="Import saved passwords"]')
    const firefox = () => [...document.querySelectorAll<HTMLOptionElement>('[aria-label="Browser profile"]:enabled option:enabled')]
      .find(option => option.value && option.textContent?.includes('Firefox'))
    await waitFor(() => Boolean(firefox()), 'No fixture profile')
    if (passwords) throw new Error('Passkey recovery also selected passwords')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitFor(() => !document.querySelector('[role="dialog"]'), 'Profile import dialog did not close')
    importCookies.click()
    await waitFor(() => Boolean(firefox()), 'Recovery did not reopen')
    const profile = document.querySelector<HTMLSelectElement>('[aria-label="Browser profile"]')!
    profile.value = firefox()!.value
    profile.dispatchEvent(new Event('change', { bubbles: true }))
    const action = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === name)
    await waitFor(() => !action('Import')?.disabled && Boolean(action('Import')), 'No import action')
    action('Import')!.click()
    await waitFor(() => Boolean(action('Continue in Jaz')), 'No return action after cookie import')
    action('Continue in Jaz')!.click()
    await waitFor(() => !notice() && document.querySelector<PreviewWebviewElement>('webview')!.getURL() === other + '/', 'Did not resume at the opener origin')

    for (const transport of ['usb', 'internal']) {
      await navigate(other + '/login?authenticator=' + transport, 'Authenticator ready')
      const attachment = transport === 'usb' ? 'cross-platform' : 'platform'
      const result = await evaluate<string>(`(async () => {
        const timeout = AbortSignal.timeout(4000)
        const caps = await PublicKeyCredential.getClientCapabilities()
        const platform = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
        if (caps.userVerifyingPlatformAuthenticator !== platform) return 'incorrect platform availability'
        const challenge = crypto.getRandomValues(new Uint8Array(32))
        const key = await navigator.credentials.create({
          signal: timeout,
          publicKey: {
            challenge,
            rp: { name: 'Example' },
            user: { id: new Uint8Array(16), name: 'Example account', displayName: 'Example account' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            authenticatorSelection: { authenticatorAttachment: '${attachment}', residentKey: 'required' },
          },
        })
        const assertion = await navigator.credentials.get({
          signal: timeout,
          publicKey: {
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            hints: ['client-device', 'security-key'],
            allowCredentials: ${transport === 'usb'} ? [{ type: 'public-key', id: key.rawId, transports: ['internal', 'usb', 'hybrid'] }] : [],
            userVerification: 'required',
          },
        })
        const data = JSON.parse(new TextDecoder().decode(assertion.response.clientDataJSON))
        if (assertion.authenticatorAttachment !== '${attachment}') return 'incorrect authenticator'
        return assertion.id === key.id && data.origin === location.origin && assertion.response.signature.byteLength > 0
          ? 'signed in' : 'bad assertion'
      })().catch(error => error.name + ': ' + error.message)`)
      if (result !== 'signed in') throw new Error(`${transport} WebAuthn sign-in: ${result}`)
    }
    if (JSON.stringify(await window.smoke.openedURLs()) !== JSON.stringify(opened) || notice()) {
      throw new Error('Successful native sign-in triggered browser recovery')
    }
  } finally {
    await window.smoke.navigationProbe(false)
  }
}
