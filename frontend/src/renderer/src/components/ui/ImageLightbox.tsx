import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Dialog } from '@/components/ui/Dialog'
import { IconButton } from '@/components/ui/IconButton'

export function ImageLightbox({ src, alt, onClose, onError, children }: {
  src: string
  alt: string
  onClose: () => void
  onError: () => void
  children?: ReactNode
}) {
  return (
    <Dialog
      open
      title={alt || 'Image'}
      onClose={onClose}
      backdropClassName="bg-black/55 backdrop-blur-[7px] [-webkit-app-region:no-drag] dark:bg-black/50"
      className="max-w-full"
    >
      <IconButton
        variant="inverse"
        aria-label="Close"
        onClick={onClose}
        className="absolute right-0 bottom-full mb-2 bg-black/35 after:absolute after:-inset-1 hover:bg-black/50 dark:bg-white/10 dark:hover:bg-white/20"
      >
        <X size={17} />
      </IconButton>
      <figure>
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={onError}
          className="max-h-[calc(100dvh-6rem)] max-w-full rounded-[8px] shadow-2xl outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
        />
        {children ? (
          <figcaption className="pointer-events-none absolute top-full left-1/2 mt-3 flex w-max max-w-[calc(100dvw-3rem)] -translate-x-1/2 gap-2 text-xs text-white/90 text-shadow-sm">
            {children}
          </figcaption>
        ) : null}
      </figure>
    </Dialog>
  )
}
