import { type HTMLMotionProps, motion } from 'motion/react'

type Variant = 'ghost' | 'inverse' | 'primary' | 'danger'
export type IconButtonSize = '2xs' | 'xs' | 'sm' | 'md' | 'lg'

// Heights mirror the text Button scale (sm h-7 / md h-8 / lg h-9) so icon and
// text buttons line up in a toolbar; xs is for compact in-row icon actions and
// 2xs for actions inside a field.
const sizes: Record<IconButtonSize, string> = {
  '2xs': 'size-5',
  xs: 'size-6',
  sm: 'size-7',
  md: 'size-8',
  lg: 'size-9',
}

const variants: Record<Variant, string> = {
  ghost: 'text-ink-3 hover:bg-surface-2 hover:text-ink disabled:opacity-50',
  inverse: 'text-white/80 hover:bg-white/15 hover:text-white disabled:opacity-50',
  primary:
    'bg-primary text-on-primary shadow-sm hover:bg-primary-strong disabled:bg-surface-2 disabled:text-ink-3 disabled:shadow-none',
  danger: 'text-ink-3 hover:bg-danger-soft hover:text-danger disabled:opacity-50',
}

// Circular icon-only button, matching the pill control language.
export function IconButton({
  variant = 'ghost',
  size = 'md',
  className = '',
  children,
  ...props
}: {
  variant?: Variant
  size?: IconButtonSize
} & HTMLMotionProps<'button'>) {
  return (
    <motion.button
      type="button"
      whileTap={props.disabled ? undefined : { scale: 0.96 }}
      className={`grid shrink-0 cursor-pointer place-items-center rounded-full transition-colors duration-150 disabled:cursor-default ${sizes[size]} ${variants[variant]} ${className}`}
      {...props}
    >
      {children}
    </motion.button>
  )
}
