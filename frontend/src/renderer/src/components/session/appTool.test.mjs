import { expect, test } from 'bun:test'
import { liveArtifacts } from './artifactDelivery'
import { QueryClient } from '@tanstack/react-query'
import { keys } from '@/lib/query/keys'
import { isAppDraftExpired, isAppToolCall, parseAppToolOutput } from '@/lib/appTool'

test('create_artifact and the names saved transcripts used for it are recognised directly, prefixed and through deferred call_tool', () => {
  for (const tool of ['create_artifact', 'publish_app', 'prepare_app_draft']) {
    expect(isAppToolCall({ tool_name: tool })).toBe(true)
    expect(isAppToolCall({ tool_name: `mcp__jaztools__${tool}` })).toBe(true)
    expect(isAppToolCall({ title: `mcp.jaztools.${tool}` })).toBe(true)
    expect(isAppToolCall({ tool_name: `jaztools: ${tool}` })).toBe(true)
    expect(isAppToolCall({ tool_name: 'call_tool', raw_input: { name: tool, arguments: { title: 'Clock' } } })).toBe(true)
    // An unrelated tool that happens to carry a `name` argument is not an app tool.
    expect(isAppToolCall({ tool_name: 'write_file', raw_input: { name: tool } })).toBe(false)
  }
  expect(isAppToolCall({ tool_name: 'show_widget' })).toBe(false)
})

test('a saved app and an app held for approval are read from every agent envelope, and errors from none', () => {
  const published = { note: 'Saved to the user\'s Apps.', app_id: 'a'.repeat(26), title: 'World Clock', kind: 'artifact', version: 1, visibility: 'private' }
  const app = { app: { id: published.app_id, title: 'World Clock', kind: 'artifact' } }
  expect(parseAppToolOutput(JSON.stringify(published))).toEqual(app)
  expect(parseAppToolOutput({ error: null, result: { content: [{ type: 'text', text: JSON.stringify(published) }] } })).toEqual(app)
  expect(parseAppToolOutput({ result: { structuredContent: published } })).toEqual(app)

  const staged = {
    note: 'Not saved yet.',
    draft_id: 'adraft_123',
    bundle_sha256: 'a'.repeat(64),
    title: 'Summariser',
    kind: 'document',
    capabilities: ['storage:personal', 'ai:complete'],
    allowed_tools: [],
    expires_at: '2026-11-27T18:00:00Z',
  }
  expect(parseAppToolOutput(JSON.stringify(staged))).toEqual({
    draft: {
      draft_id: 'adraft_123',
      bundle_sha256: 'a'.repeat(64),
      target_app_id: undefined,
      title: 'Summariser',
      kind: 'document',
      capabilities: ['storage:personal', 'ai:complete'],
      allowed_tools: [],
      expires_at: '2026-11-27T18:00:00Z',
    },
  })

  expect(parseAppToolOutput({ error: 'bundle exceeds limit' })).toBeNull()
  expect(parseAppToolOutput({ isError: true, content: [{ type: 'text', text: JSON.stringify(published) }] })).toBeNull()
  expect(parseAppToolOutput(undefined)).toBeNull()

  expect(isAppDraftExpired('2026-11-27T16:00:00Z', Date.parse('2026-11-27T17:00:00Z'))).toBe(true)
  expect(isAppDraftExpired('2026-11-27T18:00:00Z', Date.parse('2026-11-27T17:00:00Z'))).toBe(false)
})

test('a similarly named plugin tool cannot deliver a saved artifact', () => {
  expect(isAppToolCall({ title: 'MCP Tool other.create_artifact' })).toBe(false)
  expect(isAppToolCall({ title: 'MCP Tool create_artifact', mcp: { server_id: 'other', tool: 'create_artifact' } })).toBe(false)
  expect(isAppToolCall({ title: 'MCP Tool create_artifact', raw_input: { server: 'other', tool: 'create_artifact' } })).toBe(false)
  expect(isAppToolCall({ tool_name: 'other.create_artifact' })).toBe(false)
  expect(isAppToolCall({ tool_name: 'other.create_artifact', title: 'create_artifact' })).toBe(false)
  expect(isAppToolCall({ tool_name: 'other.call_tool', raw_input: { name: 'create_artifact' } })).toBe(false)
  expect(isAppToolCall({ tool_name: 'mcp__other__create_artifact' })).toBe(false)
})

test('a live completion opens once in its own thread and never on a replay, snapshot, draft or failure', () => {
  const client = new QueryClient()
  const detail = keys.appDetail('a')
  const call = { id: 'save', title: 'MCP Tool create_artifact', status: 'completed', raw_output: JSON.stringify({ app_id: 'a', title: 'Report' }) }
  const event = { type: 'acp_tool', session_id: 'thread', acp: { id: 'thread', tool_calls: [call] } }
  const update = (changes) => ({ ...event, acp: { ...event.acp, tool_calls: [{ ...call, ...changes }] } })
  const prior = update({ id: 'hydrated', raw_output: { app_id: 'hydrated-app' } })
  const buffered = update({ id: 'buffered', raw_output: { app_id: 'buffered-app' } })
  client.setQueryData(keys.sessionMessages('thread'), { events: [prior] })
  client.setQueryData(keys.sessionEvents('thread'), [buffered])
  const take = liveArtifacts('thread', client)
  expect(take({ ...prior, seq: 42 }, true)).toEqual([])
  expect(take({ ...buffered, seq: 43 }, true)).toEqual([])
  expect(take({ ...event, session_id: 'other' }, true)).toEqual([])
  expect(take({ ...event, acp: { ...event.acp, id: 'child' } }, true)).toEqual([])
  expect(take({ ...event, type: 'acp' }, true)).toEqual([])
  expect(take(update({ status: 'in_progress' }), true)).toEqual([])
  expect(take(update({ status: 'failed' }), true)).toEqual([])
  expect(take(update({ raw_output: { draft_id: 'pending', bundle_sha256: 'hash' } }), true)).toEqual([])
  expect(take(update({ id: 'past', raw_output: { app_id: 'past-app' } }), false)).toEqual([])
  expect(take(update({ id: 'past', raw_output: { app_id: 'past-app' } }), true)).toEqual([])
  client.setQueryData(keys.apps(), [])
  client.setQueryData(detail, { title: 'Old report' })
  client.setQueryData(keys.appDetail('other'), { title: 'Unrelated' })
  expect(take(event, true)).toEqual([{ id: 'a', title: 'Report', kind: 'artifact' }])
  expect(client.getQueryState(detail).isInvalidated).toBe(true)
  expect(client.getQueryState(keys.apps()).isInvalidated).toBe(true)
  expect(client.getQueryState(keys.appDetail('other')).isInvalidated).toBe(false)
  client.setQueryData(detail, { title: 'Report' })
  expect(take(event, true)).toEqual([])
  expect(client.getQueryState(detail).isInvalidated).toBe(false)
  expect(take(update({ id: 'next' }), true)).toEqual([])
  expect(client.getQueryState(detail).isInvalidated).toBe(true)
  client.clear()
})
