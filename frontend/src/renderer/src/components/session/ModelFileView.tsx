import CadViewer from '@/components/canvas/CadViewer'
import { Segmented } from '@/components/ui/Segmented'

export default function ModelFileView({ load, path }: { load: (signal: AbortSignal) => Promise<ArrayBuffer>; path: string }) {
  return (
    <CadViewer load={load} path={path} active frame={({ model, status, views, view, choose }) => (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center gap-3 px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate text-xs text-ink-3">{status}</span>
          <Segmented value={view} options={views} onChange={choose} layoutId={`model-view:${path}`} />
        </div>
        <div className="relative min-h-0 flex-1">{model}</div>
      </div>
    )} />
  )
}
