import { motion, type MotionProps } from 'motion/react'
import { createContext, useContext, type ComponentProps } from 'react'

export const SidebarLayout = createContext<Pick<MotionProps, 'layout' | 'layoutDependency' | 'transition'>>({})

// Keep the subscription here so a slide only updates the positioned element,
// leaving the transcript and composer children intact.
export function SidebarAnchor(props: ComponentProps<typeof motion.div>) {
  const layout = useContext(SidebarLayout)
  return <motion.div {...layout} {...props} />
}
