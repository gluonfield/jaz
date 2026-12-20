import { createContext } from 'react'

// Whether what reaches a turn now is arriving as the person watches. While a
// thread catches up with what it missed, its text was there already.
export const LiveTurnContext = createContext(true)
