import { X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Dialog } from '@/components/ui/Dialog'
import { IconButton } from '@/components/ui/IconButton'

export function ImageLightbox({ src, alt, onError, label, title, className, children, caption }: {
  src: string
  alt: string
  onError: () => void
  label: string
  title?: string
  className: string
  children: ReactNode
  caption?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        title={title}
        className={`max-w-full cursor-zoom-in focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${className}`}
        onClick={() => setOpen(true)}
      >
        {children}
      </button>
      {open ? (
        <Dialog
          open
          title={alt || 'Image'}
          onClose={close}
          backdropClassName="bg-black/55 backdrop-blur-[7px] [container-type:size] [-webkit-app-region:no-drag] dark:bg-black/50"
          className="max-w-full"
        >
          <IconButton
            variant="inverse"
            aria-label="Close"
            onClick={close}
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
              className="max-h-[calc(100cqh-6rem)] max-w-full rounded-[8px] shadow-2xl outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
            />
            {caption ? (
              <figcaption className="pointer-events-none absolute top-full left-1/2 mt-3 flex w-max max-w-[calc(100cqw-3rem)] -translate-x-1/2 gap-2 text-xs text-white/90 text-shadow-sm">
                {caption}
              </figcaption>
            ) : null}
          </figure>
        </Dialog>
      ) : null}
    </>
  )
}
