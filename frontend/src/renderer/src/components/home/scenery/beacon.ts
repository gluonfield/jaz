import { type Landscape, W, H, wave, repeat } from '@/components/home/scenery/drawing'

const { cos, sin, abs } = Math

export const beacon: Landscape = (brush) => {
  const {
    transform,
    random,
    range,
    gaussian,
    tone,
    box,
    path,
    line,
    tint,
    fleck,
    star,
    stars,
    fadeBand,
    fillBelow,
    sprite,
    stamp,
    ripples,
    twinkles,
    ridge,
    pine,
  } = brush
  const aqua = tone('#4498af', '#69baca')
  const fog = tone('#89c6c5', '#e0ece3')
  const gold = tone('#ffcf82', '#fcb952')
  const sun = tone('#ffe9af', '#c6883e')
  const rock = tone('#101e2e', '#345376')
  const ink = tone('#080f20', '#133152')
  fadeBand(273, 262, aqua, 0.52)
  fadeBand(273, 130, fog, 0.68)
  tint(806, 265, 676, 185, tone('#87aaa8', '#ffda99'), 0.74)
  stars()
  const far = ridge(
    [
      [0, 140],
      [163, 178],
      [231, 204],
      [338, 220],
      [472, 266],
      [562, 278],
      [682, 246],
      [731, 248],
      [772, 227],
      [916, 207],
      [973, 174],
      [1022, 168],
      [1074, 129],
      [1110, 141],
      [1200, 114],
    ],
    0.87,
  )
  fillBelow(wave(far), tone('#2d556e', '#82aabd'))
  fadeBand(265, 143, fog, 0.71)
  const mid = ridge(
    [
      [0, 210],
      [160, 214],
      [271, 230],
      [463, 277],
      [732, 276],
      [806, 247],
      [922, 238],
      [1000, 192],
      [1080, 204],
      [1200, 160],
    ],
    0.65,
  )
  fillBelow(wave(mid), tone('#1c4057', '#5589a0'))
  fadeBand(277, 98, fog, 0.43)
  const x = 285
  const y = 110
  const beam = sprite(970, 260, (ctx) => {
    ctx.translate(0, 130)
    repeat(93, (i) => {
      const w = (i + 1) * 0.75
      path(`M0 0L968 ${w + 2}V${-w}Z`, tone('#ffdf9c', '#f7af53'), 0.009)
    })
    repeat(7200, () => {
      const d = random() * 966
      fleck(
        d,
        gaussian() * (2 + d * 0.039),
        range(0.7, 2.1),
        random() > 0.5 ? sun : gold,
        range(0.22, 0.92) * (1 - (0.8 * d) / 960),
      )
    })
  })

  repeat(19, () => {
    const u = range(593, 805)
    const v = 110 + sin(u / 42) * 24 + gaussian() * 17
    const w = range(3, 9)
    path(`M${u - w} ${v}q${w * 0.75} -1.5 ${w} ${w * 0.56}q2 -6 ${w} ${-w * 0.63}`, tone('#b8d8d7', '#395166'), 0.94, 1.6)
  })
  const base = 272
  box(0, base, W, H - base, tone('#0e2c43', '#4e96ae'))
  fadeBand(base, -168, aqua, 0.39)
  fadeBand(base, -42, fog, 0.65)
  repeat(5500, () => {
    const d = random() ** 2
    const u = random() * W
    const v = base + d * 152
    const sunlit = abs(u - 640 + sin(v * 0.2) * 10) < range(14, 64) + d * 140
    box(
      u,
      v,
      range(0.4, 7 + d * 43),
      range(0.35, 0.83 + d * 1.89),
      sunlit ? tone('#ffca90', '#fce9b4') : random() < 0.6 ? fog : ink,
      range(0.14, 0.8) * (1 - 0.42 * d),
    )
  })
  const cliff = ridge(
    [
      [0, 201],
      [57, 213],
      [87, 222],
      [103, 209],
      [190, 211],
      [265, 234],
      [340, 228],
      [392, 249],
      [403, 283],
      [415, 287],
      [440, 333],
      [468, 330],
      [484, 349],
      [548, 386],
      [580, 382],
      [634, 426],
      [1200, 450],
    ],
    1.3,
  )
  fillBelow(wave(cliff, 0, W, 1), rock)
  repeat(760, () => {
    const u = range(0, 620)
    const v = cliff(u) + random() ** 2 * 165
    const t = range(1, 18)
    path(`M${u} ${v}l${t} ${t * 0.32}l${-t * 1.5} ${t * 2.75}Z`, random() > 0.23 ? ink : aqua, range(0.08, 0.46))
  })
  for (let i = 0; i < 195; i += 5) pine(i, cliff(i) + 9, range(8, 36), ink)
  function house(x: number, y: number, w: number) {
    box(x, y - w * 0.5, w, w * 0.6, tone('#172236', '#486172'))
    path(`M${x} ${y - w * 0.5}l${w * 0.2} ${-w * 0.28}h${w * 0.71}l${w * 0.18} ${w * 0.28}Z`, tone('#7e4c45', '#ab4b40'))
    repeat(3, (i) => box(x + 5 + i * w * 0.27, y - w * 0.31, 4.8, 7, tone('#ffd785', '#273856')))
  }
  house(191, 226, 58)
  house(322, 238, 43)
  path('M260 235L272 127H298L312 235Z', tone('#8ca1ad', '#fefaec'))
  path('M260 235L272 127H283L277 235Z', tone('#37495f', '#abb9bc'))
  path('M288 127H298L312 235H304Z', tone('#ffc58c', '#ffc578'))
  path('M269 151H301L304 171H267Z', tone('#b1574c', '#d55540'))
  repeat(3, (i) => box(285, 141 + i * 34, 5, 10, ink))
  box(280, 211, 12, 23, ink)
  box(265, 123, 41, 7, ink)
  box(270, 102, 31, 21, ink)
  box(273, 103, 25, 17, '#ffbd50')
  path('M266 101L285 87L305 101Z', ink)
  line(285, 90, 285, 75, ink, 1, 2)
  line(259, 117, 311, 117, ink)
  repeat(7, (i) => box(259 + 8.5 * i, 116, 1.5, 10, ink))
  tint(x, y, 93, 74, gold, 0.78)
  tint(x, y, 62, 32, gold, 0.79)
  star(x + 3, y, 10, '#fffadb')
  box(278, 105, 16, 10, '#fffde7')
  repeat(1600, () => {
    const u = range(0, 566)
    fleck(u, cliff(u) + gaussian() * 3, range(0.6, 2.5), random() < 0.2 ? gold : aqua, random() * 0.8)
  })
  const boat = sprite(68, 72, (ctx) => {
    ctx.translate(-868, -245)
    path('M874 304H927L917 310H886Z', ink)
    path('M902 297L902 252L878 297ZM906 297V265L920 297Z', tone('#ffe3b8', '#fffdf3'))
    line(904, 251, 904, 304, ink)
  })
  return (t) => {
    twinkles(t, 80)
    const turn = sin(t * 0.43)
    transform(x + 2, y, 0.071 + turn * 0.078, () => {
      stamp(beam, 0, -130, 0.8 + 0.2 * cos(t * 0.43))
    })
    star(x + 3, y, 10 + 2 * turn, '#fffbe5', 0.86)
    const u = 902 + sin(t * 0.31) * 3
    const v = 307 + sin(t * 1.48) * 1.85
    transform(u, v, 0.047 * sin(t * 1.48 + 0.55), () => {
      stamp(boat, -34, -62)
    })
    ripples(t, 826, 274, 596, 145, fog, 320)
    ripples(t, u, 311, 36, 42, sun, 58)
    ripples(t, 663 + turn * 65, 279, 110, 89, tone('#fff2cb', '#fff9de'), 119)
  }
}
