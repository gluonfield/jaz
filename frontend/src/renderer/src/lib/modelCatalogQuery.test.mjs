import { expect, spyOn, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { modelCatalogQuery } from './models'

const settings = {
  acp_options: {
    codex: { provider_mode: 'agent_defaults', supports_auth: true, auth_provider_id: 'openai' },
  },
}

test.each([
  ['codex', 'openai', '/v1/acp/agents/codex/models', ['acp', 'agents', 'codex', 'models']],
  ['codex', 'openai-api-key', '/v1/model-providers/openai-api-key/models?agent=codex', ['acp', 'agents', 'codex', 'provider-models', 'openai-api-key']],
  ['', 'openrouter', '/v1/model-providers/openrouter/models', ['model-providers', 'openrouter', 'models']],
])('requests the correct catalog and cache entry for %s / %s', async (agent, provider, path, key) => {
  const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ models: [] }))
  const client = new QueryClient()
  try {
    const query = modelCatalogQuery(agent, provider, settings)
    await client.fetchQuery(query)

    const url = new URL(fetch.mock.calls[0][0])
    expect(url.pathname + url.search).toBe(path)
    expect(query.queryKey).toEqual(key)
  } finally {
    client.clear()
    fetch.mockRestore()
  }
})
