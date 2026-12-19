import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { NewSessionHome } from '@/components/home/NewSessionHome'
import { useMachineAccess } from '@/components/home/useMachineAccess'
import { ToastProvider } from '@/components/ui/toast'
import { machineBridgeQuery, type MachineBridgeShareConfig } from '@/lib/api/machineBridge'
import type { Project } from '@/lib/api/projects'
import { createSession } from '@/lib/api/sessions'

const scope = { account: 'account', workspaceID: 'workspace' }
const changes: object[] = []
let thread: object | undefined
const config: MachineBridgeShareConfig = { enabled: true, display_name: 'Laptop', grants: [], allow_exec: false }
const project: Project = { id: 'project', name: 'Project', description: '', role: 'admin', archived: false, default_model: '' }
const folder = '/work/checkout'

window.fetch = async (input, init) => {
  const url = new URL(String(input))
  if (url.pathname === '/v1/filesystem/dirs') return Response.json({ path: folder, dirs: [] })
  if (url.pathname === '/v1/threads') {
    thread = JSON.parse(String(init?.body))
    return Response.json({ id: 'chat', run_id: 'chat', status: 'idle' })
  }
  if (url.pathname.endsWith('/machine-bridge/folder')) {
    const path = url.searchParams.get('path') || (config.grants.length === 1 ? config.grants[0].root_path : '')
    const grant = config.grants.find((item) => item.root_path === path)
    return Response.json({ path, grant_id: grant?.id, mode: grant?.mode })
  }
  if (url.pathname.endsWith('/machine-bridge')) {
    if (init?.method === 'PATCH') {
      const change = JSON.parse(String(init.body))
      changes.push(change)
      if (change.directory) config.grants.push({ id: 'work', mode: 'rw', root_path: change.directory })
      if (change.allow_exec) config.allow_exec = true
    }
    return Response.json({ connected: true, device_id: 'laptop', config })
  }
  return new Response('{}', { status: 404 })
}

function Home() {
  const [local, setLocal] = useState(false)
  const bridge = useQuery(machineBridgeQuery(scope))
  const access = useMachineAccess(scope, local ? bridge : undefined, project.id, project)
  return (
    <NewSessionHome
      creating={false}
      disabled={local && !access?.execution}
      notice={access?.notice}
      setup={
        <>
          <button onClick={() => setLocal(true)}>This machine</button>
          {access?.control}
        </>
      }
      model={<button>Gemini 4 Neon High</button>}
      onVoice={() => {}}
      onSend={async (text) => {
        await createSession({ backend: 'cloud', space_id: project.id, ...access?.execution }, { message: { text }, requestId: 'opening' })
      }}
    />
  )
}

createRoot(document.body).render(
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider><main className="h-screen"><Home /></main></ToastProvider>
  </QueryClientProvider>,
)

async function until<T>(read: () => T) {
  for (let i = 0; i < 150; i++) {
    const value = read()
    if (value) return value
    await new Promise(requestAnimationFrame)
  }
  throw new Error(document.body.innerText)
}

const button = (label: string) => until(() =>
  [...document.querySelectorAll('button')].find((item) => item.textContent === label && !item.disabled),
)

Object.assign(window, {
  async prepare() {
    const draft = await until(() => document.querySelector('textarea'))
    const machine = await button('This machine')
    machine.click()
    const choose = await button('Choose folder')
    const capsule = draft.closest('.rounded-composer')!.getBoundingClientRect()
    const blocked = {
      height: capsule.height,
      actionBelow: choose.getBoundingClientRect().top >= capsule.bottom,
      disabled: draft.disabled,
      voiceDisabled: Boolean(document.querySelector('[aria-label="Voice mode"]:disabled')),
    }
    choose.click()
    const steps: Record<string, number> = {}
    for (const label of ['Use folder', 'Allow folder', 'Allow commands']) {
      const action = await button(label)
      steps[label] = changes.length
      action.click()
    }
    await until(() => draft.isConnected && !draft.disabled)
    draft.focus()
    return { blocked, steps }
  },
  async send() {
    const submit = await until(() => document.querySelector<HTMLButtonElement>('[aria-label="Send message"]:enabled'))
    submit.click()
    return { changes, thread: await until(() => thread) }
  },
})
