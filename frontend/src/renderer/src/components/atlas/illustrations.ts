const ink = '#203e58'
const clay = '#b84a39'
const gold = '#d59a60'
const paper = '#faf4e5'
const pi = Math.PI
const repeat = (n: number, f: (index: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join('')
const line = (d: string, color: string, w = 1, alpha = 1) => `<path d="${d}" stroke="${color}" stroke-width="${w}" opacity="${alpha}" fill="none"/>`
const dot = (x: number, y: number, r: number, color: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`
const contour = (x: number, y: number, r: number, c = ink, opacity = 0.5, w = 1) =>
  `<circle cx="${x}" cy="${y}" r="${r}" stroke="${c}" opacity="${opacity}" stroke-width="${w}" fill="none"/>`
const ring = (n: number, r: number, len: number, color: string, w = 1, opacity = 1) =>
  repeat(n, (i) => {
    const t = (i * 2 * pi) / n
    const a = r + (i % 5 ? len : len * 1.8)
    return line(`M${r * Math.sin(t)} ${-r * Math.cos(t)}L${a * Math.sin(t)} ${-a * Math.cos(t)}`, color, w, opacity)
  })
const wash = `<defs>
<linearGradient id="copper" x2=".8" y2=".6"><stop stop-color="#f5c682"/><stop offset=".54" stop-color="#ca653c"/><stop offset="1" stop-color="#783c35"/></linearGradient>
<linearGradient id="blue" x2=".5" y2="1"><stop stop-color="#7b9dae"/><stop offset=".64" stop-color="#355774"/><stop offset="1" stop-color="#1d364b"/></linearGradient>
<radialGradient id="haze"><stop stop-color="#d88a59" stop-opacity=".35"/><stop offset="1" stop-color="#df955a" stop-opacity="0"/></radialGradient>
</defs>`
const blue = 'url(#blue)'
const copper = 'url(#copper)'
const rect = (x: number, y: number, w: number, h: number, r: number, c: string, s = ink, sw = 1.6) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}" stroke="${s}" stroke-width="${sw}"/>`
const shape = (d: string, c: string, s = ink, w = 1.6) => `<path d="${d}" fill="${c}" stroke="${s}" stroke-width="${w}"/>`
const trace = (x: number, y: number, w: number, rows: number) =>
  repeat(rows, (i) => line(`M${x} ${y + i * 11}h${w * (i % 3 === 2 ? 0.58 : 1)}`, ink, 2.7, 0.52))
const book = () => rect(0, 0, 156, 191, 5, paper) + rect(19, 22, 48, 6, 2, clay, clay) + trace(19, 48, 117, 3) + trace(19, 93, 117, 7)
const art: Record<string, () => string> = {
  desktop: () => `
   ${rect(80, 30, 320, 205, 13, blue)}
   ${rect(90, 40, 300, 181, 5, paper)}
   ${shape('M81 235H399L439 258H41Z', '#b4c1be')}${shape('M41 258H439Q434 266 422 266H58Q46 266 41 258', '#76929f')}
   ${line('M199 257l7-10h69l7 10', ink, 1.2)}
   ${repeat(2, (j) => repeat(18, (i) => line(`M${100 + i * 15} ${240 + j * 4}h11`, ink, 1.5, 0.52)))}
   ${rect(91, 41, 77, 179, 4, '#dcd9c9', 'none')}
   ${[clay, gold, ink].map((c, i) => dot(103 + i * 11, 53, 3.2, c)).join('')}
   ${trace(103, 80, 50, 6)}${line('M168 40V220M168 65H390', ink, 1, 0.4)}
   ${dot(191, 90, 6, clay)}${trace(206, 89, 150, 2)}${rect(190, 120, 73, 74, 6, blue)}
   ${line('M202 164h49m-45 7h40m-34 7h28M207 157a19 19 0 1 1 39 0', paper, 3)}${trace(283, 132, 77, 6)}`,
  cloud: () => `
   ${repeat(
     3,
     (i) => `<g transform="translate(0 ${-31 * i})">
    ${shape('M109 199L240 235 371 199V222L240 260 109 222Z', blue)}
    ${shape('M109 199L240 165 371 199 240 235Z', '#c4d4cf')}
    ${repeat(12, (k) => line(`M${124 + 8 * k} ${209 + 2.25 * k}v9`, paper, 2, 0.62))}
    ${[0, 1, 2].map((k) => dot(321 + 14 * k, 224 - 4 * k, 3.2, k === 1 ? gold : paper)).join('')}</g>`,
   )}
   ${shape('M153 150C70 147 99 56 158 73C177 3 279 0 301 69C383 44 406 149 331 150Z', blue)}
   ${shape('M146 140C63 137 94 46 151 63C170 -7 272 -10 294 59C376 34 399 139 324 140Z', paper)}
   ${repeat(6, (i) => line(`M${149 + i * 4} 129q-31 -8 -28 -35`, ink, 1, 0.28))}
   ${line('M215 120V66m-17 17 17-17 17 17', clay, 7)}${line('M261 66v54m-17-17 17 17 17-17', ink, 7)}`,
  harness: () => `
   ${repeat(9, (i) => {
     const y = 76 + i * 19
     const d = `M106 ${y}C189 ${y} 209 ${228 - i * 23} 263 ${228 - i * 23}S327 ${y} 374 ${y}`
     return line(d, ink, 12) + line(d, [gold, '#7396a2', clay][i % 3], 10) + line(d, paper, 1.7, 0.53)
   })}
   ${repeat(
     2,
     (i) => `<g transform="translate(${i ? 478 : 2} 0) scale(${i ? -1 : 1} 1)">
    ${rect(68, 55, 50, 187, 8, blue)}${rect(94, 59, 10, 179, 4, '#96aebb')}
    ${repeat(9, (k) => rect(47, 70 + k * 19, 22, 10, 2, '#dfa761'))}
    ${[66, 231].map((y) => dot(82, y, 4, paper)).join('')}</g>`,
   )}
   ${line('M120 31H358M120 23v16M358 23v16', ink, 1, 0.55)}`,
  mobile: () => `<g transform="translate(240 148) rotate(14) translate(-240 -148)">
   ${rect(172, 12, 143, 275, 24, blue)}${rect(164, 7, 143, 275, 24, '#a0b2b9')}${rect(170, 12, 131, 264, 21, paper)}
   ${rect(213, 20, 44, 10, 6, ink)}${dot(249, 25, 2, '#879ca5')}
   ${rect(161, 60, 3, 25, 2, ink)}${rect(161, 92, 3, 20, 2, ink)}
   ${line('M183 47h105', ink, 1, 0.28)}${trace(186, 66, 78, 2)}
   ${rect(205, 98, 82, 32, 11, blue)}${line('M217 110h56m-45 9h45', paper, 2)}
   ${dot(187, 156, 7, clay)}${trace(204, 155, 79, 3)}
   ${rect(180, 224, 111, 31, 15, '#efe7d3', '#c8bda9')}
   ${dot(275, 240, 10, clay)}${line('M275 245v-10m-4 4 4-4 4 4', paper, 1.75)}
   ${line('M213 267h45', ink, 4)}</g>`,
  plugins: () => `<g transform="rotate(-23 240 150)">
   ${repeat(
     2,
     (i) => `<g transform="translate(${i ? 480 : 0} 0) scale(${i ? -1 : 1} 1)">
   ${line('M20 210Q16 133 124 150', ink, 19)}${line('M20 210Q16 133 124 150', i ? clay : '#638497', 15)}
   ${rect(82, 127, 59, 45, 6, i ? copper : blue)}${repeat(5, (k) => line(`M${90 + k * 8} 130v38`, ink, 3, 0.64))}
   ${rect(131, 96, 66, 107, 14, i ? copper : blue)}
   ${rect(183, 92, 19, 115, 7, i ? '#dc905d' : '#8198a4')}
   ${repeat(3, (k) => rect(201, 111 + 32 * k, i ? 5 : 29, 14, 3, i ? ink : gold))}
   ${line('M144 117v64M151 117v64', paper, 2, 0.53)}</g>`,
   )}
   ${line('M233 91V52M215 99l-12-24M251 99l12-24M233 208v39', clay, 3)}</g>`,
  releases: () => `
   <path d="M18 242C101 347 237 180 147 176S98 294 226 192" stroke="${clay}" stroke-width="2.5" stroke-dasharray="6 7" fill="none"/>
   ${shape('M53 111L431 32 265 243 215 183Z', paper)}
   ${shape('M53 111L431 32 187 149Z', '#edcf94')}
   ${shape('M187 149L431 32 221 174 185 238Z', copper)}
   ${shape('M185 238L221 174 250 198Z', blue)}
   ${shape('M221 174L431 32 318 258Z', paper)}
   ${repeat(12, (i) => line(`M${225 + i * 6} ${173 + i * 5.1}l${71 - i * 3} ${-48 + i * 2}`, ink, 0.95, 0.32))}
   ${line('M323 245L421 49', clay, 4)}`,
  specs: () => `<g transform="rotate(-9 240 150)">
   ${rect(105, 35, 255, 224, 5, blue)}${rect(117, 48, 231, 198, 0, 'none', paper, 1)}
   ${repeat(13, (i) => line(`M${128 + i * 17} 48V246`, paper, 0.7, 0.31))}
   ${repeat(11, (i) => line(`M117 ${58 + i * 17}h231`, paper, 0.7, 0.31))}
   ${contour(218, 144, 65, paper, 1, 2)}${contour(218, 144, 49, paper)}${contour(218, 144, 22, paper, 1, 2)}
   ${line('M218 61v165M133 144h171M153 73h130M153 67v12m130-12v12M257 213h91m-66 0v33', paper, 1.6)}
   ${rect(85, 30, 34, 236, 12, '#eee3c6')}${contour(102, 252, 10)}${contour(102, 252, 5)}
   <g transform="rotate(32 311 144)">${rect(295, 13, 23, 216, 4, copper)}${line('M301 15v209', paper, 2, 0.7)}
   ${rect(294, 36, 25, 14, 2, '#9fb3b1')}${shape('M295 229L306 266 318 229Z', '#fdd79b')}${shape('M303 255L306 266 310 255Z', ink)}</g></g>`,
  folder: () =>
    shape('M96 249V62H198L221 87H381V249Z', blue) +
    `<g transform="translate(194 36) rotate(5)">${book()}</g>` +
    shape('M96 249L119 127H405L381 249Z', copper) +
    line('M145 151h94m-94 13h61', paper, 3),
  pages: () => `<g transform="translate(151 62) rotate(-11)">${book()}</g><g transform="translate(174 31) rotate(10)">${book()}</g>`,
}
const dial = `<g transform="translate(240 150)">${dot(0, 0, 151, 'url(#haze)')}${contour(0, 0, 134, ink, 0.22)}${ring(72, 135, 4, ink, 1, 0.33)}</g>`
const illustrations = new Map<string, string>()

export function illustration(icon: string) {
  const name = Object.hasOwn(art, icon) ? icon : 'folder'
  const cached = illustrations.get(name)
  if (cached) return cached
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 300" stroke-linecap="round" stroke-linejoin="round">${wash}${dial}${art[name]()}</svg>`
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  illustrations.set(name, url)
  return url
}
