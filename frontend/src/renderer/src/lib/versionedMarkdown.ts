import type { QueryKey } from '@tanstack/react-query'

export interface VersionedMarkdown {
  body_md: string
  version: string
  read_only?: boolean
}

// A Markdown document saved with optimistic concurrency: saves carry the version they edited.
export interface VersionedMarkdownSource {
  queryKey: QueryKey
  load: (signal?: AbortSignal) => Promise<VersionedMarkdown>
  save: (body: string, expectedVersion: string) => Promise<VersionedMarkdown>
  conflictCurrent?: (error: unknown) => VersionedMarkdown | null
}
