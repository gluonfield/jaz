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
    oval,
    reflect,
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

  const gulls = Array.from({ length: 12 }, () => {
    const u = range(688, 885)
    return [u, 122 + sin(u / 42) * 18 + gaussian() * 11, range(3, 8)]
  })
  const coast = tone('#21455c', '#437991')
  for (let u = 739; u < W; u += 2) {
    const v = 271 - (u - 739) * 0.07 + 4 * sin(u / 17) + 3 * cos(u / 9)
    box(u, v, 2, 280 - v, coast)
    if (v < 263 && random() < 0.7) pine(u, v + 3, range(3, 9), coast)
    if (random() < 0.32) box(u, range(266, 271), range(0.6, 2), 1, sun, 0.8)
  }
  const base = 272
  box(0, base, W, H - base, tone('#0e2c43', '#4e96ae'))
  fadeBand(base, -168, aqua, 0.39)
  fadeBand(base, -42, fog, 0.65)
  reflect(base, 137, 0.55)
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
  for (const [u, v, r] of [[464, 310, 14], [513, 357, 26], [566, 376, 10]]) {
    transform(u, v, 0, (ctx) => {
      ctx.scale(r, r)
      path('M-1 0L-.47 -.32L-.12 -.6L.49 -.48L1 0Z', rock)
      path('M-.12 -.6L.49 -.48L1 0L.44 -.06Z', aqua, 0.5)
      oval(0, 0.07, 0.95, 0.07, ink, 0.6)
    })
    repeat(56, () => box(u + gaussian() * r, v + gaussian() * 3, range(1, 8), 0.8, fog, 0.58))
  }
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
  const slab = new Path2D('M0 0L0.61 -0.09L1 0.1L0.68 0.85L0.23 1L-0.19 0.43Z')
  const edge = new Path2D('M0.61 -0.09L1 0.1L0.68 0.85L0.57 0.32Z')
  repeat(370, () => {
    const u = range(0, 620)
    const v = cliff(u) + random() ** 2 * 172
    const w = range(3, 24)
    const h = w * range(0.7, 3.6)
    transform(u, v, range(0.04, 0.54), (ctx) => {
      ctx.scale(w, h)
      path(slab, ink, range(0.32, 0.82))
      path(edge, aqua, range(0.05, 0.29))
      line(0, 0, 0.61, -0.09, fog, range(0.055, 0.34), 0.77 / h)
    })
  })
  for (let i = 0; i < 195; i += 5) pine(i, cliff(i) + 9, range(8, 36), ink)
  const roof = tone('#904d43', '#b34a35')
  const wall = tone('#1d3045', '#e1d3b3')
  const glass = tone('#ffda88', '#234560')
  const trim = tone('#ffd297', '#fff2ca')
  function cottage(x: number, y: number, size: number) {
    transform(x, y, 0, (ctx) => {
      ctx.scale(size, size)
      box(0, -33, 54, 33, wall)
      box(31, -54, 6, 17, ink)
      box(30, -55, 8, 2, roof)
      path('M-3 -31L11 -49H46L57 -31Z', roof)
      path('M34 -31L45 -48L56 -31V1H34Z', trim, 0.42)
      repeat(6, (i) => line(12 + i * 6, -48, i * 6, -31, ink, 0.35, 0.8))
      path('M-3 -31H33L45 -49L57 -31', ink, 1, 2)
      line(11, -49, 46, -49, trim, 0.8)
      repeat(3, (i) => {
        const u = 4 + i * 10
        box(u, -23, 6, 9, glass)
        line(u + 3, -23, u + 3, -14, ink, 0.8, 0.8)
        line(u - 1, -13, u + 7, -13, trim, 0.6)
      })
      box(40, -18, 8, 18, ink)
      box(42, -16, 4, 6, glass)
      oval(45, -31, 2.7, 2.7, glass)
    })
  }
  cottage(190, 222, 1)
  cottage(325, 234, 0.76)
  path('M260 235L272 127H298L312 235Z', tone('#92a9b6', '#fefaec'))
  path('M260 235L272 127H283L277 235Z', tone('#37495f', '#abb9bc'))
  path('M288 127H298L312 235H304Z', tone('#ffc58c', '#ffc578'))
  path('M269 151Q285 154 301 151L304 171Q285 175 267 171Z', roof)
  path('M291 153L301 151L304 171L294 173Z', '#f9874c', 0.83)
  repeat(145, () => {
    const v = 132 + Math.floor(random() * 25) * 4
    const w = 9 + (v - 132) / 10
    box(283 + range(-w, w), v, range(1, 5), 1.2, random() < 0.5 ? trim : ink, 0.18)
  })
  repeat(3, (i) => {
    const top = 137 + i * 30
    box(283, top, 6, 10, ink)
    box(284, top + 1, 3, 7, i === 1 ? glass : wall)
    box(282, top + 10, 9, 1, trim)
  })
  path('M279 235V217Q285 209 291 217V235Z', ink)
  box(281, 219, 8, 5, glass)
  box(260, 232, 52, 4, ink)
  path('M259 123H311L297 132H272Z', ink)
  box(270, 102, 31, 21, ink)
  box(273, 103, 25, 17, '#ffbd50')
  path('M266 101Q281 97 285 86Q290 97 305 101Z', ink)
  path('M285 86Q290 97 305 101H293Z', roof)
  line(285, 90, 285, 75, ink, 1, 1.6)
  oval(285, 75, 1.8, 1.8, gold)
  tint(x, y, 86, 74, gold, 0.6)
  tint(x, y, 58, 28, gold, 0.76)
  box(279, 105, 14, 10, '#fffde7')
  for (const u of [273, 278, 293, 298]) line(u, 102, u, 121, ink, 0.67, 1.4)
  for (const v of [117, 123, 126]) line(259, v, 311, v, ink)
  repeat(11, (i) => box(259 + 5.1 * i, 116, 1.1, 10, ink))
  line(260, 116, 310, 116, trim, 0.73, 0.8)
  for (let u = 125; u < 395; u += 11) {
    if (u >= 190 && u <= 351) continue
    const v = cliff(u)
    line(u, v, u, v - 7, ink, 0.94, 1.8)
    line(u, v - 5, u + 11, cliff(u + 11) - 5, ink, 0.83, 0.9)
  }
  path('M166 214L190 211L208 223L240 219L269 235H316L333 228L367 235V245H207Z', rock)
  for (let u = 0; u < 395; u += 0.85) {
    const v = cliff(u)
    const h = range(1, 7) * (0.8 + 0.55 * cos(u / 8))
    line(u, v + 2, u + h * 0.6, v - h, random() < 0.8 ? coast : gold, range(0.28, 0.8))
  }
  repeat(1200, () => {
    const u = range(0, 566)
    fleck(u, cliff(u) + gaussian() * 3, range(0.6, 2.5), random() < 0.2 ? gold : aqua, random() * 0.8)
  })
  const sail = tone('#ffe2b5', '#fffdf4')
  const boat = sprite(72, 80, (ctx) => {
    ctx.translate(36, 67)
    path('M-30 -5Q-9 0 28 -5L18 4H-19Z', ink)
    path('M-30 -5Q-9 0 28 -5', roof, 1, 2)
    box(-13, -8, 14, 5, wall)
    line(0, -63, 0, -3, ink, 1, 1.6)
    path('M-2 -56Q-20 -33 -26 -11Q-11 -8 -2 -12ZM3 -48L22 -9L3 -11Z', sail)
    path('M-2 -56Q-13 -34 -13 -10L-2 -12ZM3 -48L22 -9L16 -10Z', gold, 0.47)
    path('M-17 -32L-2 -31M-23 -20L-2 -20M3 -26L14 -24', roof, 0.44, 0.7)
    path('M0 -62L-13 -59L0 -56Z', '#e76d4f')
    line(-28, -5, -2, -56, ink, 0.6, 0.65)
  })
  const gull = new Path2D('M-1 -0.75Q-0.5 -0.61 0 0.1Q0.4 -0.76 1 -0.75Q0.5 -0.43 0 0.4Q-0.5 -0.43 -1 -0.75')
  return (t) => {
    twinkles(t, 80)
    for (const [u, v, r] of gulls) {
      const wing = 0.66 + 0.36 * sin(t * 3.2 + u)
      transform(u + 16 * sin(0.19 * t + v / 29), v + 3 * cos(0.8 * t + r), 0, (ctx) => {
        ctx.scale(r, r * wing)
        path(gull, tone('#c7e5de', '#395166'), 0.84)
      })
    }
    const turn = sin(t * 0.43)
    transform(x + 2, y, 0.071 + turn * 0.078, () => {
      stamp(beam, 0, -130, 0.8 + 0.2 * cos(t * 0.43))
    })
    star(x + 3, y, 10 + 2 * turn, '#fffbe5', 0.86)
    const u = 902 + sin(t * 0.31) * 3
    const v = 307 + sin(t * 1.48) * 1.85
    repeat(21, (i) => {
      const w = 24 - i
      const shift = 4 * sin(i * 13 + t * 1.6)
      box(u - w + shift, v + 5 + i * 1.75, w * 1.7, 1.3, i < 3 ? ink : sail, 0.46 - i * 0.018)
    })
    transform(u, v, 0.047 * sin(t * 1.48 + 0.55), () => {
      stamp(boat, -36, -67)
    })
    ripples(t, 826, 274, 596, 145, fog, 320)
    ripples(t, u, 311, 36, 42, sun, 58)
    ripples(t, 663 + turn * 65, 279, 110, 89, tone('#fff2cb', '#fff9de'), 119)
  }
}
