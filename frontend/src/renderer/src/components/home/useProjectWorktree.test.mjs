import { expect, spyOn, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useProjectWorktree } from '@/components/home/useProjectWorktree'
import { projectStartFolderQuery } from '@/lib/api/projects'

const project = 'project'
const folder = { path: '/work/project' }

function ComposerWorktree({ projectId }) {
  const { control, worktree } = useProjectWorktree(projectId, false)
  expect(worktree).toBeUndefined()
  return control
}

async function render(projectId, startFolder) {
  const client = new QueryClient()
  if (projectId) {
    const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      expect(new URL(url).pathname).toBe(`/v1/spaces/${project}/start-folder`)
      return Response.json(startFolder)
    })
    try {
      await client.fetchQuery(projectStartFolderQuery(projectId))
    } finally {
      fetch.mockRestore()
    }
  }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ComposerWorktree, { projectId })))
}

test('a git folder exposes the composer override even when the project defaults to editing in place', async () => {
  const inPlace = await render(project, { ...folder, default_worktree: false })
  expect(inPlace).toContain('role="switch"')
  expect(inPlace).toContain('Worktree')
  expect(inPlace).toContain('aria-checked="false"')
  expect(await render(project, { ...folder, default_worktree: true })).toContain('aria-checked="true"')
})

test('a non-git folder and a thread without a folder have no worktree override', async () => {
  expect(await render(project, folder)).toBe('')
  expect(await render(project, null)).toBe('')
  expect(await render('')).toBe('')
})
