import { useSyncExternalStore } from 'react'
import type { Plugin } from '@/lib/api/plugins'

// The 3D model viewer is built into this app, so this device keeps whether it is connected.
export const MODEL_VIEWER_PLUGIN_ID = 'model-viewer'
const KEY = 'jaz.modelViewer'
const CHANGE = 'jaz:model-viewer'

const connected = () => localStorage.getItem(KEY) !== 'off'

export function setModelViewerConnected(on: boolean) {
  if (on) localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, 'off')
  window.dispatchEvent(new Event(CHANGE))
}

function subscribe(change: () => void) {
  window.addEventListener(CHANGE, change)
  window.addEventListener('storage', change)
  return () => {
    window.removeEventListener(CHANGE, change)
    window.removeEventListener('storage', change)
  }
}

export function useModelViewerConnected() {
  return useSyncExternalStore(subscribe, connected, () => true)
}

export function modelViewerPlugin(on: boolean): Plugin {
  return {
    id: MODEL_VIEWER_PLUGIN_ID,
    name: MODEL_VIEWER_PLUGIN_ID,
    display_name: '3D Model Viewer',
    description: 'Open STEP, IGES, STL, OBJ, glTF and other 3D models in the side panel and Canvas.',
    category: 'design',
    author: 'Jaz',
    icon: { kind: 'initials', value: '3D' },
    origin: 'builtin',
    installed: on,
    enabled: on,
  }
}
