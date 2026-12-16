import { Search, X } from 'lucide-react'
import { useRef, type InputHTMLAttributes } from 'react'
import { IconButton } from '@/components/ui/IconButton'

// The pill search input used across settings surfaces and the side panel's
// New tab. Height and responsive tweaks come from the caller via `className`.
export function SearchField({
  value,
  onChange,
  placeholder,
  className = '',
  ...rest
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  className?: string
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'placeholder' | 'className'>) {
  const input = useRef<HTMLInputElement>(null)

  return (
    <div className="relative">
      <Search
        size={14}
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3"
      />
      <input
        ref={input}
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder.replace(/…$/, '')}
        className={`w-full rounded-full bg-ink/10 pl-8 text-[13px] text-ink outline-none transition duration-150 placeholder:text-ink-3 focus:bg-ink/15 focus:ring-1 focus:ring-ink/25 ${value ? 'pr-9' : 'pr-3'} ${className}`}
        {...rest}
      />
      {value ? (
        <IconButton
          size="xs"
          aria-label="Clear search"
          onClick={() => {
            onChange('')
            input.current?.focus()
          }}
          className="absolute right-1.5 top-1/2 -translate-y-1/2"
        >
          <X size={12} />
        </IconButton>
      ) : null}
    </div>
  )
}
