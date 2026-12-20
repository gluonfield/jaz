import { createContext } from 'react'

// Whether what a thread receives now arrives as the person watches. While it
// catches up on what it missed, what comes in was there already.
export const LiveThreadContext = createContext(true)
