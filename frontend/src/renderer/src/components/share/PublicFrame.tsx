// HTML from a public link, loaded straight from Cloud, which serves it under an
// opaque origin that reaches no network but its own bundle. Cloud sends it
// without the workspace theme, so it sits on a light ground where plain text
// stays readable.
export function PublicFrame({ title, src, className }: { title: string; src: string; className: string }) {
  return (
    <iframe
      title={title}
      src={src}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      loading="lazy"
      className={`block w-full border-0 bg-white [color-scheme:light] ${className}`}
    />
  )
}
