import type { MouseEvent } from 'react'

// A full-screen drawer has no visible "outside" to tap, so a tap on any
// non-interactive (empty) area inside it dismisses the drawer the way a backdrop
// scrim would for a partial one. Interactive descendants keep their own behavior.
export function dismissOnEmptyTap(onDismiss: () => void) {
  return (event: MouseEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).closest('a, button, input, textarea')) onDismiss()
  }
}
