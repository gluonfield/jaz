import { useSyncExternalStore } from 'react'

const key = 'jaz.experimentalFeatures.enabled'
const change = 'jaz:experimental-features'

function subscribe(listener: () => void) {
  window.addEventListener(change, listener)
  window.addEventListener('storage', listener)
  return () => {
    window.removeEventListener(change, listener)
    window.removeEventListener('storage', listener)
  }
}

function enabled() {
  try {
    return localStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}

export function useExperimentalFeatures() {
  return useSyncExternalStore(subscribe, enabled, () => false)
}

export function setExperimentalFeatures(value: boolean) {
  try {
    if (value) localStorage.setItem(key, 'true')
    else localStorage.removeItem(key)
  } catch {
    return
  }
  window.dispatchEvent(new Event(change))
}
