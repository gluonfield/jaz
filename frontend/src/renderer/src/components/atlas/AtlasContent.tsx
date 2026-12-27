import { useState } from 'react'
import type { FileReference } from '@shared/fileReader'
import { ArtifactFrame } from '@/components/artifacts/ArtifactFrame'
import { FileReaderPanel } from '@/components/session/FileReaderPanel'
import type { AtlasNode } from '@/lib/api/atlas'
import { useSessionFileRawUrl } from '@/lib/hooks/useSessionFileRawUrl'
import { metricPoints } from './tree'

type Series = NonNullable<AtlasNode['metric']>

export function Trend({ series }: { series: Series }) {
  const points = metricPoints(series)
  if (!points) return null
  return (
    <svg viewBox="0 0 53 17" fill="none" aria-hidden>
      <path d="M2 14H50M2 8H50M2 2H50" stroke="currentColor" opacity=".12" strokeWidth=".16" />
      <polyline points={points.line} stroke="currentColor" strokeWidth=".55" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={points.end.x} cy={points.end.y} r=".85" fill="var(--rust)" />
    </svg>
  )
}

function Metric({ series, preview }: { series: Series; preview: boolean }) {
  const last = series[series.length - 1]
  return (
    <div className="atlas-metric">
      <strong>{last.value.toLocaleString(undefined, { maximumSignificantDigits: 15 })}</strong>
      <time>{last.date}</time>
      <Trend series={series} />
      {!preview && (
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {series.map(({ date, value }) => (
              <tr key={date}>
                <td>{date}</td>
                <td>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

export function AtlasImage({ sessionId, path, title }: { sessionId: string; path: string; title: string }) {
  const { url, renewExpired } = useSessionFileRawUrl(sessionId, { path })
  const [failed, setFailed] = useState(false)
  if (failed) return <span>Image unavailable</span>
  return (
    <img
      draggable={false}
      src={url}
      alt={title}
      onError={() => {
        if (!renewExpired()) setFailed(true)
      }}
    />
  )
}

export function AtlasContent({
  node,
  sessionId,
  root,
  preview = false,
  visible = true,
  working,
  onOpenFile,
}: {
  node: AtlasNode
  sessionId: string
  root: string
  preview?: boolean
  visible?: boolean
  working?: boolean
  onOpenFile: (file: FileReference) => void
}) {
  if (node.html) {
    return <ArtifactFrame input={{ title: node.title, code: node.html, loadingMessages: [] }} />
  }
  if (preview && node.image) return <AtlasImage key={node.image} sessionId={sessionId} path={`${root}/${node.image}`} title={node.title} />
  const path = node.file || node.image
  if (path) {
    return (
      <FileReaderPanel
        sessionId={sessionId}
        fileRef={{ path: `${root}/${path}` }}
        visible={visible}
        working={working}
        preview={preview}
        onOpenFile={onOpenFile}
      />
    )
  }
  return node.metric?.length ? <Metric series={node.metric} preview={preview} /> : null
}
