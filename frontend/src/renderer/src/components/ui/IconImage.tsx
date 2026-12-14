import type { CSSProperties } from 'react'
import { isGlyph } from '@/lib/glyph'

// Glyphs take the text colour, so they dim, brighten and theme like the
// built-in icons; logos keep their own colours.
export function IconImage({ src, className = '', style, onError }: { src: string; className?: string; style?: CSSProperties; onError?: () => void }) {
  if (isGlyph(src)) {
    return <span aria-hidden className={`shrink-0 bg-current ${className}`} style={{ ...style, maskImage: `url("${src}")`, maskSize: 'contain', maskRepeat: 'no-repeat', maskPosition: 'center' }} />
  }
  return <img src={src} alt="" className={`shrink-0 object-contain ${className}`} style={style} referrerPolicy="no-referrer" onError={onError} />
}
