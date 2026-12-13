(() => {
  const send = (method, params, id) => parent.postMessage({ jsonrpc: '2.0', method, params, ...(id !== undefined && { id }) }, '*')
  const failed = message => send('jaz/widget-error', { message })
  addEventListener('error', event => {
    if (event.message === 'ResizeObserver loop completed with undelivered notifications.' || event.message === 'ResizeObserver loop limit exceeded') return
    if (event.target instanceof HTMLScriptElement) failed('An app script could not load.')
    else if (event instanceof ErrorEvent) failed('The app encountered a script error.')
  }, true)
  addEventListener('securitypolicyviolation', event => {
    if (['script-src-elem', 'connect-src'].includes(event.effectiveDirective)) failed('The app tried to use a resource outside its allowed domains.')
  })
  addEventListener('DOMContentLoaded', () => {
    let last
    const body = document.body
    new ResizeObserver(() => {
      const height = Math.ceil(body.getBoundingClientRect().bottom + parseFloat(getComputedStyle(body).marginBottom))
      if (height > 0 && height !== last) send('jaz/intrinsic-height', { height })
      last = height
    }).observe(body)
  })

  if (!document.currentScript.hasAttribute('data-skybridge')) return
  let sequence = 0
  const pending = new Map()
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = 'skybridge-' + ++sequence
    pending.set(id, { resolve, reject })
    send(method, params, id)
  })
  const update = globals => {
    Object.assign(window.openai, globals)
    dispatchEvent(new CustomEvent('openai:set_globals', { detail: { globals } }))
  }
  const context = host => update({
    ...host,
    maxHeight: host.containerDimensions?.maxHeight ?? host.containerDimensions?.height,
  })
  window.openai = {
    toolInput: {},
    toolOutput: null,
    toolResponseMetadata: null,
    widgetState: null,
    setWidgetState: async state => update({ widgetState: state }),
    callTool: (name, args = {}) => request('tools/call', { name, arguments: args }),
    openExternal: ({ href }) => request('ui/open-link', { url: href }),
    sendFollowUpMessage: ({ prompt }) => request('ui/message', { role: 'user', content: [{ type: 'text', text: prompt }] }),
    requestDisplayMode: ({ mode }) => request('ui/request-display-mode', { mode }),
    notifyIntrinsicHeight: height => send('ui/notifications/size-changed', { height }),
  }
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || data?.jsonrpc !== '2.0') return
    const call = pending.get(data.id)
    if (call) {
      pending.delete(data.id)
      if (data.error) call.reject(new Error(data.error.message))
      else call.resolve(data.result)
      return
    }
    const result = data.params
    switch (data.method) {
      case 'ui/notifications/host-context-changed':
        context(result)
        break
      case 'ui/notifications/tool-input':
        update({ toolInput: result.arguments })
        break
      case 'ui/notifications/tool-result':
        update({
          toolOutput: result.structuredContent ?? null,
          toolResponseMetadata: {
            ...result._meta,
            status: result.isError ? 'error' : 'success',
            call_tool_result: result,
            mcp_tool_result: result,
          },
        })
        break
      case 'ui/resource-teardown':
        parent.postMessage({ jsonrpc: '2.0', id: data.id, result: {} }, '*')
    }
  })
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'Skybridge', version: '1' },
    appCapabilities: {},
  }).then(({ hostContext }) => {
    context(hostContext)
    send('ui/notifications/initialized')
  }).catch(() => failed('The app could not connect.'))
})()
