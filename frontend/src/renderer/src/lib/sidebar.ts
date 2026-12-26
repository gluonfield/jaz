import type { MotionProps } from 'motion/react'
import { createContext } from 'react'

export const SidebarVisibility = createContext<((open: boolean) => void) | null>(null)

export const SidebarLayout = createContext<Pick<MotionProps, 'layout' | 'layoutDependency' | 'transition'>>({})
