import { documentFormat } from '@shared/fileReader'

type Format = NonNullable<ReturnType<typeof documentFormat>>

const COLORS: Partial<Record<Format, string>> = {
  pdf: 'text-red-600 dark:text-red-400',
  pptx: 'text-orange-600 dark:text-orange-400',
  spreadsheet: 'text-green-600 dark:text-green-500',
  docx: 'text-blue-600 dark:text-blue-400',
  md: 'text-ink-2',
  audio: 'text-violet-600 dark:text-violet-400',
  video: 'text-violet-600 dark:text-violet-400',
}

export type DocumentKind = { type: string; badge: string; color: string }

// A file the reader shows as a document, with the type written under its name
// and on its icon.
export function documentKind(name: string): DocumentKind | undefined {
  const format = documentFormat(name)
  const color = format && COLORS[format]
  if (!color) return undefined
  const type = name.slice(name.lastIndexOf('.') + 1).toUpperCase()
  return { type, badge: format === 'md' ? 'MD' : type.slice(0, 3), color }
}

export function FileTypeIcon({ kind }: { kind: DocumentKind }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={`size-8 shrink-0 ${kind.color}`}>
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 15V7.5A2.5 2.5 0 0 1 11.5 5H18l5 5v5" />
        <path d="M18 5v3.5a1.5 1.5 0 0 0 1.5 1.5H23" />
      </g>
      <text x="16" y="25.5" fill="currentColor" textAnchor="middle" fontSize="8.5" fontWeight="700" letterSpacing="0.2">{kind.badge}</text>
    </svg>
  )
}
