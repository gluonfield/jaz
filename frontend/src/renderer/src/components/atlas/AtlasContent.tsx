import { memo, useContext, useState } from 'react'
import type { FileReference } from '@shared/fileReader'
import { FrameBridge, SandboxedFrame } from '@/components/artifacts/SandboxedFrame'
import { buildArtifactDocument } from '@/lib/artifactDocument'
import { useArtifactThemeCSS } from '@/lib/hooks/useArtifactThemeCSS'
import { FileReaderPanel } from '@/components/session/FileReaderPanel'
import type { AtlasNode } from '@/lib/api/atlas'
import { useSessionFileRawUrl } from '@/lib/hooks/useSessionFileRawUrl'
import { metricPoints, type Detail } from './tree'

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

export interface Reader {
  sessionId: string
  root: string
  onOpenFile: (file: FileReference) => void
}

function AtlasWidget({ title, html }: Extract<Detail, { kind: 'widget' }>) {
  const theme = useArtifactThemeCSS()
  const hostScript = useContext(FrameBridge)?.hostScript
  const doc = buildArtifactDocument({ title, code: html, loadingMessages: [] }, theme, { hostScript })
  return <SandboxedFrame title={title} document={doc} className="atlas-widget" />
}

export const AtlasContent = memo(function AtlasContent({
  detail,
  reader,
  preview = false,
  working,
}: {
  detail: Detail
  reader: Reader
  preview?: boolean
  working?: boolean
}) {
  if (detail.kind === 'widget') return <AtlasWidget {...detail} />
  if (detail.kind === 'metric') return <Metric series={detail.series} preview={preview} />
  return (
    <FileReaderPanel
      sessionId={reader.sessionId}
      fileRef={{ path: `${reader.root}/${detail.path}` }}
      visible
      working={working}
      preview={preview}
      onOpenFile={reader.onOpenFile}
    />
  )
})
