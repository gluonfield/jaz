import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Favicon } from '@/components/ui/Favicon'

const url = 'https://console.cloud.google.com/'

function renderAfterLoads(load) {
  function Probe() {
    const icon = Favicon.type({ url })
    if (icon.type === 'img') load(icon.props)
    return icon
  }
  return renderToStaticMarkup(createElement(Probe))
}

test.each([
  [16, 'fallback'],
  [64, 'site icon'],
])('Google S2 %d px response renders the %s', (size, expected) => {
  const html = renderAfterLoads(({ src, onError, onLoad, style }) => {
    if (src.endsWith('/favicon.ico') || src.endsWith('/favicon.svg')) {
      onError()
    } else {
      expect(src).toContain('google.com/s2/favicons?')
      expect(style?.visibility).toBe('hidden')
      onLoad({ currentTarget: { naturalWidth: size, naturalHeight: size, style } })
    }
  })
  if (expected === 'fallback') {
    expect(html).toContain('lucide-globe')
    expect(html).not.toContain('<img')
  } else {
    expect(html).toContain('<img')
    expect(html).toContain('google.com/s2/favicons?')
    expect(html).not.toContain('visibility:hidden')
  }
})

test('a site-served 16 px favicon remains visible', () => {
  const html = renderAfterLoads(({ src, onLoad }) => {
    expect(src).toBe(`${url}favicon.ico`)
    onLoad?.({ currentTarget: { naturalWidth: 16, naturalHeight: 16 } })
  })
  expect(html).toContain(`src="${url}favicon.ico"`)
  expect(html).not.toContain('visibility:hidden')
})
