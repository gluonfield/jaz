import { screen } from 'electron'

export function cursorDisplay() {
  if (process.platform === 'linux' && (process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland')) {
    return screen.getPrimaryDisplay()
  }
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
}
