import { contextBridge, ipcRenderer } from 'electron'

// Sandboxed frame preloads must be self-contained.
const channel = 'jaz:browser-passkey-fallback'

if (window.isSecureContext) {
  const signal = crypto.randomUUID()
  window.addEventListener(signal, async (event) => {
    const id = (event as CustomEvent<string>).detail
    if (!document.hasFocus() || typeof id !== 'string') return
    if (await ipcRenderer.invoke(channel, id)) window.dispatchEvent(new Event(id))
  })
  window.addEventListener(signal + ':end', (event) => {
    const id = (event as CustomEvent<string>).detail
    if (typeof id === 'string') ipcRenderer.send(channel, id)
  })
  contextBridge.executeInMainWorld({
    func: (signal: string) => {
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
            hybridTransport: false,
            immediateGet: false,
            passkeyPlatformAuthenticator: platform,
            userVerifyingPlatformAuthenticator: platform,
          }
        }
      }

      type Options = (CredentialRequestOptions | CredentialCreationOptions) & { mediation?: string; uiMode?: string }
      const dispatch = EventTarget.prototype.dispatchEvent.bind(window)
      const notify = (name: string, detail: string) => dispatch(new CustomEvent(name, { detail }))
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

          // Start Chromium immediately. Only a request ID crosses the isolated-world boundary.
          const cancel = new AbortController()
          const abort = options.signal ? AbortSignal.any([options.signal, cancel.signal]) : cancel.signal
          const request = native.call(this, Object.create(options, { signal: { value: abort } }))
          const id = crypto.randomUUID()
          const stop = () => cancel.abort(new DOMException('The request was cancelled.', 'NotAllowedError'))
          window.addEventListener(id, stop, { signal: abort })
          void available().then((platform) => {
            if (!abort.aborted && !platform) notify(signal, id)
          })
          return request.finally(() => {
            cancel.abort()
            notify(signal + ':end', id)
          })
        }
      }
    },
    args: [signal],
  })
}
