import { powerSaveBlocker, type WebContents } from 'electron'

const active = new Set<object>()
let blocker: number | undefined

export function setPowerActivity(source: object, working: boolean): void {
  if (working) active.add(source)
  else active.delete(source)
  if (active.size && blocker === undefined) {
    blocker = powerSaveBlocker.start('prevent-app-suspension')
  } else if (!active.size && blocker !== undefined) {
    powerSaveBlocker.stop(blocker)
    blocker = undefined
  }
}

const renderers = new WeakMap<WebContents, { original: boolean; sources: Set<object> }>()

export function setVoiceActivity(contents: WebContents, source: object, working: boolean): void {
  setPowerActivity(source, working)
  if (contents.isDestroyed()) return
  let entry = renderers.get(contents)
  if (working) {
    if (!entry) {
      entry = { original: contents.getBackgroundThrottling(), sources: new Set() }
      renderers.set(contents, entry)
      contents.setBackgroundThrottling(false)
    }
    entry.sources.add(source)
  } else if (entry?.sources.delete(source) && !entry.sources.size) {
    renderers.delete(contents)
    contents.setBackgroundThrottling(entry.original)
  }
}
