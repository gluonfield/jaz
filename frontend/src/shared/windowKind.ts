// Secondary windows are spawned with `--jaz-<kind>-window` so the renderer can
// drop the app chrome and render that surface full-bleed.
export const SECONDARY_WINDOW_KINDS = ['board', 'app', 'voice', 'launcher', 'permission', 'island', 'quick-dictate'] as const

export type WindowKind = 'main' | (typeof SECONDARY_WINDOW_KINDS)[number]

// Route state a secondary window hands the main window with a route it opens.
export interface OpenRouteState {
  startVoice: true
}
