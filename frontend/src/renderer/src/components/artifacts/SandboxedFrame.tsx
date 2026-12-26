import { useRef, type ComponentProps } from 'react'

// Create the URL inside the opaque origin. Navigating away discards the
// loader and its URL, and the page never has a URL on the app's origin.
const loader = `<!doctype html><meta name="referrer" content="no-referrer"><script>
  addEventListener('message', ({ source, data }) => {
    if (source === parent && data instanceof Blob) location.replace(URL.createObjectURL(data))
  })
</script>`

export function SandboxedFrame({ document, onLoad, ...props }: Pick<ComponentProps<'iframe'>, 'ref' | 'title' | 'style' | 'className'> & {
  document: string | Blob
  onLoad: () => void
}) {
  const sent = useRef(false)
  return <iframe
    {...props}
    sandbox="allow-scripts allow-forms"
    referrerPolicy="no-referrer"
    srcDoc={typeof document === 'string' ? document : loader}
    onLoad={({ currentTarget }) => {
      if (typeof document !== 'string' && !sent.current) {
        sent.current = true
        currentTarget.contentWindow?.postMessage(document, '*')
      } else {
        onLoad()
      }
    }}
  />
}
