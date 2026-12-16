import { contextBridge, ipcRenderer } from 'electron'

// Sandboxed frame preloads must be self-contained.
const channel = 'jaz:browser-passkey-fallback'

if (window.isSecureContext) {
  // Chromium accepts one outstanding WebAuthn operation per frame. A rejected
  // concurrent call must not close the first request’s sheet.
  let current: (() => void) | undefined
  function observe(cancel?: () => void) {
    if (current) return
    const finish = () => {
      current = undefined
      if (cancel) ipcRenderer.send(channel)
    }
    current = finish
    if (cancel) {
      void PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().then(async (platform) => {
        if (platform || current !== finish || !document.hasFocus()) return
        if (await ipcRenderer.invoke(channel) && current === finish) cancel()
      })
    }
    return finish
  }

  contextBridge.executeInMainWorld({
    func: (watch: typeof observe, hybrid: boolean) => {
      if (typeof PublicKeyCredential !== 'function' || typeof CredentialsContainer !== 'function') return
      const available = PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable.bind(PublicKeyCredential)
      const capabilities = PublicKeyCredential.getClientCapabilities?.bind(PublicKeyCredential)
      PublicKeyCredential.isConditionalMediationAvailable = async () => false
      if (capabilities) {
        PublicKeyCredential.getClientCapabilities = async () => {
          const [caps, platform] = await Promise.all([capabilities(), available()])
          return {
            ...caps,
            conditionalCreate: false,
            conditionalGet: false,
            hybridTransport: hybrid && caps.hybridTransport,
            immediateGet: false,
            passkeyPlatformAuthenticator: platform || (hybrid && caps.hybridTransport),
            userVerifyingPlatformAuthenticator: platform,
          }
        }
      }

      type Options = (CredentialRequestOptions | CredentialCreationOptions) & { mediation?: string; uiMode?: string }
      for (const kind of ['get', 'create'] as const) {
        const native = CredentialsContainer.prototype[kind] as (options?: Options) => Promise<Credential | null>
        CredentialsContainer.prototype[kind] = function (this: CredentialsContainer, options?: Options) {
          if (!options?.publicKey || options.signal?.aborted) return native.call(this, options)
          if (options.mediation === 'conditional') {
            return Promise.reject(new DOMException('Conditional mediation is not supported.', 'NotSupportedError'))
          }
          if (options.mediation === 'immediate' || options.uiMode === 'immediate') {
            return Promise.reject(new DOMException('No passkey is available in this browser.', 'NotAllowedError'))
          }
          if (options.mediation === 'silent' || window !== window.top) return native.call(this, options)
          if (hybrid && kind === 'get') return native.call(this, options).finally(watch())

          const cancel = new AbortController()
          const abort = options.signal ? AbortSignal.any([options.signal, cancel.signal]) : cancel.signal
          const request = native.call(this, Object.create(options, { signal: { value: abort } }))
          const finish = watch(() => cancel.abort(new DOMException('The request was cancelled.', 'NotAllowedError')))
          if (finish) abort.addEventListener('abort', () => finish(), { once: true })
          return request.finally(() => cancel.abort())
        }
      }
    },
    args: [observe, process.argv.includes('--jaz-webauthn-hybrid')],
  })
}
