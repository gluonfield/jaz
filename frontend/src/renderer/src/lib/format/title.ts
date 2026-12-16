// Agents often title an app the way they name a file; people read it as words.
export function displayTitle(title: string): string {
  if (/\s/.test(title)) return title
  const words = title.split(/[_-]+/).filter(Boolean).join(' ')
  if (!words || words === title) return title
  return words[0].toUpperCase() + words.slice(1)
}
