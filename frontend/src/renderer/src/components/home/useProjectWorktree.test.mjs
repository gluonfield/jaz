import { expect, spyOn, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useProjectWorktree } from '@/components/home/useProjectWorktree'
import { filesystemDirsQuery } from '@/lib/api/sessions'

const folder = { id: 'folder', path: '/work/project', worktree_mode: 'off' }

function ComposerWorktree({ folder }) {
  return useProjectWorktree(folder, false).control
}

async function render(folder, git) {
  const client = new QueryClient()
  if (folder) {
    const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const endpoint = new URL(url)
      expect(endpoint.pathname).toBe('/v1/filesystem/dirs')
      expect(endpoint.searchParams.get('path')).toBe(folder.path)
      return Response.json({ path: folder.path, git, dirs: [] })
    })
    try {
      await client.fetchQuery(filesystemDirsQuery(folder.path))
    } finally {
      fetch.mockRestore()
    }
  }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ComposerWorktree, { folder })))
}

test('a git folder exposes the composer override even when the project defaults to editing in place', async () => {
  const inPlace = await render(folder, true)
  expect(inPlace).toContain('type="checkbox"')
  expect(inPlace).toContain('Worktree')
  expect(inPlace).not.toContain('checked=""')
  expect(await render({ ...folder, worktree_mode: 'lazy' }, true)).toContain('checked=""')
})

test('a non-git folder and a thread without a folder have no worktree override', async () => {
  expect(await render({ ...folder, worktree_mode: 'lazy' }, false)).toBe('')
  expect(await render(undefined)).toBe('')
})
