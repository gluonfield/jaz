import type { ProjectOverview, ProjectOverviewThread, ProjectWorkerProgress } from './api/projects'
import { injectArtifactHost } from './artifacts'

// workerNarration says what a running worker is doing now, in one line.
export function workerNarration(worker: ProjectWorkerProgress | undefined): string {
  if (worker?.active_tool) return worker.active_tool.title || worker.active_tool.tool
  if (worker?.thinking) return 'Thinking'
  return worker?.status === 'queued' ? 'Queued' : 'Working'
}

// applyOverviewEvent folds one event of a project's overview stream into the
// overview it last showed. A diff before the first snapshot changes nothing.
export function applyOverviewEvent(overview: ProjectOverview | undefined, kind: string, data: unknown): ProjectOverview | undefined {
  if (kind === 'snapshot') return data as ProjectOverview
  if (!overview) return overview
  const body = data as Record<string, unknown>
  switch (kind) {
    case 'project':
      return { ...overview, project: body.project as ProjectOverview['project'] }
    case 'status_canvas':
      return { ...overview, status_canvas: body.status_canvas as ProjectOverview['status_canvas'] }
    case 'coordinator':
      return { ...overview, coordinator: body.coordinator as ProjectOverview['coordinator'] }
    case 'thread_updated':
      return { ...overview, threads: upsertThread(overview.threads, data as ProjectOverviewThread) }
    case 'thread_removed':
      return { ...overview, threads: removeThread(overview.threads, body.thread_id as string) }
    case 'routines':
      return { ...overview, routines: body.routines as ProjectOverview['routines'] }
    case 'artifacts':
      return { ...overview, artifacts: body.artifacts as ProjectOverview['artifacts'] }
    case 'files':
      return { ...overview, files: body.files as ProjectOverview['files'] }
    case 'counts':
      return { ...overview, counts: data as ProjectOverview['counts'] }
  }
  return overview
}

// upsertThread puts a thread, with the children it carries, in place of its
// old node when its parent is unchanged, else first under its parent, or
// first among the roots when the parent is not in the tree.
function upsertThread(roots: ProjectOverviewThread[], thread: ProjectOverviewThread): ProjectOverviewThread[] {
  const parent = thread.parent_thread_id && hasThread(roots, thread.parent_thread_id) ? thread.parent_thread_id : ''
  const replaced = replaceIn(roots, '', thread, parent)
  if (replaced) return replaced
  const rest = removeThread(roots, thread.id, false)
  return insertUnder(rest, parent, thread) ?? [thread, ...rest]
}

function hasThread(nodes: ProjectOverviewThread[], id: string): boolean {
  return nodes.some((node) => node.id === id || (node.children ? hasThread(node.children, id) : false))
}

function replaceIn(nodes: ProjectOverviewThread[], parent: string, thread: ProjectOverviewThread, want: string): ProjectOverviewThread[] | null {
  const at = nodes.findIndex((node) => node.id === thread.id)
  if (at >= 0) return parent === want ? nodes.with(at, thread) : null
  for (const [i, node] of nodes.entries()) {
    const children = node.children ? replaceIn(node.children, node.id, thread, want) : null
    if (children) return nodes.with(i, { ...node, children })
  }
  return null
}

function insertUnder(nodes: ProjectOverviewThread[], parent: string, thread: ProjectOverviewThread): ProjectOverviewThread[] | null {
  if (!parent) return null
  for (const [i, node] of nodes.entries()) {
    if (node.id === parent) return nodes.with(i, { ...node, children: [thread, ...(node.children ?? [])] })
    const children = node.children ? insertUnder(node.children, parent, thread) : null
    if (children) return nodes.with(i, { ...node, children })
  }
  return null
}

// removeThread drops a thread. Its children, which lose their parent, become
// roots, as the server's tree places them.
function removeThread(roots: ProjectOverviewThread[], id: string, promote = true): ProjectOverviewThread[] {
  const orphans: ProjectOverviewThread[] = []
  const without = (nodes: ProjectOverviewThread[]): ProjectOverviewThread[] =>
    nodes.flatMap((node) => {
      if (node.id === id) {
        orphans.push(...(node.children ?? []))
        return []
      }
      return node.children ? [{ ...node, children: without(node.children) }] : [node]
    })
  const rest = without(roots)
  return promote ? [...rest, ...orphans] : rest
}

// progressLabel is a thread's "done/total": its todo list, else its child
// tasks.
export function progressLabel(thread: ProjectOverviewThread): string {
  if (thread.todo.total > 0) return `${thread.todo.completed}/${thread.todo.total}`
  return thread.child_tally?.total ? `${thread.child_tally.done}/${thread.child_tally.total}` : ''
}

// threadProgress maps every thread with progress to its label.
export function threadProgress(roots: ProjectOverviewThread[]): Record<string, string> {
  const entries: Record<string, string> = {}
  const walk = (nodes: ProjectOverviewThread[]) => {
    for (const node of nodes) {
      const label = progressLabel(node)
      if (label) entries[node.id] = label
      if (node.children) walk(node.children)
    }
  }
  walk(roots)
  return entries
}

// The coordinator writes the canvas as self-contained HTML, so it reaches
// nothing outside its own document.
const STATUS_CANVAS_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; frame-src 'none'; base-uri 'none'; form-action 'none'"

const STATUS_CANVAS_CSS = `*{box-sizing:border-box}html,body{margin:0;background:transparent;color:var(--color-ink);font:14px/1.55 var(--font-sans);-webkit-font-smoothing:antialiased}body{padding:14px 16px}h1{margin:0 0 4px;font-size:17px;font-weight:600;letter-spacing:-.01em}h2{margin:16px 0 6px;font-size:13px;font-weight:600}p{margin:0 0 8px;color:var(--color-ink-2)}a{color:var(--color-primary);text-decoration:none}.kicker,.byline{font-size:12px;color:var(--color-ink-3)}.recap,.callout{margin:10px 0;padding:10px 12px;border-radius:var(--radius-card);background:var(--color-surface-2)}ul{margin:0;padding:0;list-style:none}ul>li{display:flex;gap:8px;align-items:baseline;padding:6px 0;border-top:1px solid var(--color-border)}ul>li:first-child{border-top:0}.prog{margin-left:auto;font-size:12px;color:var(--color-ink-3);font-variant-numeric:tabular-nums}`

// The canvas patches progress in place and hands link clicks and its height
// to the host, so live counts never reload it.
const STATUS_CANVAS_SCRIPT = `(()=>{const send=(m)=>parent.postMessage(m,'*');addEventListener('message',(e)=>{const d=e.data;if(e.source!==parent||!d||d.sp!=='thread-progress'||!d.entries)return;for(const el of document.querySelectorAll('.prog[data-sp-key]')){const v=d.entries[el.getAttribute('data-sp-key')];if(typeof v==='string'&&el.textContent!==v)el.textContent=v}});addEventListener('click',(e)=>{const a=e.target.closest&&e.target.closest('a[href]');if(!a)return;e.preventDefault();send({sp:'open',href:a.getAttribute('href')})});const size=()=>send({sp:'height',height:Math.ceil(document.documentElement.scrollHeight)});new ResizeObserver(size).observe(document.documentElement);addEventListener('load',size)})()`

export function buildStatusCanvasDocument(html: string, theme: string): string {
  return injectArtifactHost(html, theme + STATUS_CANVAS_CSS, STATUS_CANVAS_SCRIPT, STATUS_CANVAS_CSP)
}
