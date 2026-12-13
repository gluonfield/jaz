import { readFileSync } from 'node:fs'

export function releaseNotes(markdown: string): string[] {
  return markdown.split('\n').flatMap((line) => (line.startsWith('- ') ? [line.slice(2).trim()] : []))
}

export function defineReleaseEnv(): Record<string, string> {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const notes = releaseNotes(readFileSync('RELEASE-NOTES.md', 'utf8'))
  return { __JAZ_RELEASE__: JSON.stringify({ version, notes }) }
}
