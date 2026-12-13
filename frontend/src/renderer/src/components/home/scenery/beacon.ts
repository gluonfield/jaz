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
  const aqua = tone('#159fc4', '#47b7cc')
  const fog = tone('#8ce7df', '#e0ece3')
  const gold = tone('#ffcf82', '#fcb952')
  const sun = tone('#ffe9af', '#c6883e')
  const rock = tone('#101e2e', '#345376')
  const ink = tone('#080f20', '#133152')
  fadeBand(273, 262, aqua, 0.52)
  fadeBand(273, 130, fog, 0.68)
  tint(630, 273, 489, 173, tone('#ff9c70', '#ffcb88'), 0.93)
  tint(309, 167, 353, 158, tone('#677ed4', '#6eafdd'), 0.38)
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
  const x = 164
  const y = 110
  const reach = W - x + 64
  const beam = sprite(reach, 260, (ctx) => {
    ctx.translate(0, 130)
    repeat(60, (i) => {
      const w = (i + 1) * 1.3
      path(`M0 0L${reach} ${w + 2}V${-w}Z`, tone('#ffdf9c', '#f7af53'), 0.015)
    })
    tint(31, 0, 166, 22, '#ffcd63', 0.72)
    tint(44, 0, 350, 6, '#fffbbd', 0.71)
    repeat(2750, () => {
      const d = random() * reach
      fleck(
        d,
        gaussian() * (2 + d * 0.039),
        range(0.7, 2.1),
        random() > 0.5 ? sun : gold,
        range(0.22, 0.92) * (1 - (0.8 * d) / reach),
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
  tint(594, 260, 364, 68, gold, 0.64)
  tint(1096, 249, 308, 119, aqua, 0.54)
  const arch =
    'M953 274L978 253L990 211L1013 194L1037 191L1063 174L1108 183L1122 208L1128 250L1151 274H1097L1092 245L1081 223L1060 214L1044 219L1027 242L1021 274Z'
  path(arch, rock)
  path('M978 253L990 211L1013 194L1037 191L1006 216L1001 245ZM1060 214L1082 219L1103 251L1097 274L1087 243L1081 224Z', aqua, 0.55)
  path('M1136 274L1158 211L1182 205L1193 259L1201 274ZM717 274L743 245L754 214L763 208L780 216L791 254L803 274Z', coast)
  for (let u = 1002; u < 1116; u += 2) {
    const v = 183 + abs(u - 1062) * 0.49
    pine(u, v, range(6, 33), rock)
    line(u, v, u - 7, v + range(9, 27), aqua, random() * 0.14)
  }
  path('M743 245L754 214L763 208L757 233L747 249L727 264Z', fog, 0.28)
  for (let u = 751; u < 777; u += 2) pine(u, 219, range(5, 19), coast)
  fadeBand(273, 44, fog, 0.38)
  const base = 272
  box(0, base, W, H - base, tone('#0e2c43', '#4e96ae'))
  fadeBand(base, -168, aqua, 0.39)
  fadeBand(base, -42, fog, 0.65)
  reflect(base, 137, 0.55)
  repeat(3120, () => {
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
      range(0.14, 0.8) * (1 - 0.8 * d),
    )
  })
  const surf = tone('#00ffe7', '#70fff7')
  const foam = '#cdfffd'
  const breakers = [[311, 473, 113, 0.23], [334, 1092, 236, -0.13], [371, 604, 176, 0.19], [395, 924, 369, -0.21]]
  for (const [base, crest, width, slope] of breakers) {
    const top = (x: number) => base + slope * (x - crest) + sin(x / 52) * 8 + 2 * sin(x / 15) + sin(x / 4)
    transform(crest, base, slope, () => {
      tint(0, 21, width * 1.7, 77, ink, 0.87)
      tint(0, 9, width * 1.25, 48, aqua, 0.96)
    })
    for (let u = crest - width; u < crest + width; u += 2) {
      const a = 1 - ((u - crest) / width) ** 2
      const v = top(u)
      const h = range(4, 15) * a
      tint(u, v, 17, h + 6, surf, 0.22 * a)
      line(u, v, u + 9, v + h, surf, 0.68 * a, 2)
      repeat(10, () => {
        const d = random() ** 2
        const y = v + d * 35
        line(u, y, u + range(3, 25), y + gaussian(), random() < 0.5 ? surf : ink, a * (0.73 - d * 0.43))
        fleck(u + gaussian() * 3, v - gaussian() * (1 + h * 0.38), range(0.47, 2.6), foam, a * random())
      })
      line(u, v, u + 3, top(u + 3), foam, a, 1.64)
    }
  }
  for (const [u, v, r] of [[464, 310, 14], [513, 357, 26], [566, 376, 10], [1131, 384, 42], [1181, 372, 18], [703, 412, 29]]) {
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
      [102, 222],
      [161, 234],
      [234, 234],
      [276, 224],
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
  tint(507, 350, 167, 87, aqua, 0.29)
  for (let i = 0; i < 68; i += 5) pine(i, cliff(i) + 9, range(8, 36), ink)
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
  cottage(x - 95, 222, 1)
  cottage(x + 40, 234, 0.76)
  transform(x, 0, 0, () => {
    path('M-25 235L-13 127H13L27 235Z', tone('#92a9b6', '#fefaec'))
    path('M-25 235L-13 127H-2L-8 235Z', tone('#37495f', '#abb9bc'))
    path('M3 127H13L27 235H19Z', tone('#ffc58c', '#ffc578'))
    path('M-16 151Q0 154 16 151L19 171Q0 175 -18 171Z', roof)
    path('M6 153L16 151L19 171L9 173Z', '#f9874c', 0.83)
    repeat(145, () => {
      const v = 132 + Math.floor(random() * 25) * 4
      const w = 9 + (v - 132) / 10
      box(range(-w, w) - 2, v, range(1, 5), 1.2, random() < 0.5 ? trim : ink, 0.18)
    })
    repeat(3, (i) => {
      const top = 137 + i * 30
      box(-2, top, 6, 10, ink)
      box(-1, top + 1, 3, 7, i === 1 ? glass : wall)
      box(-3, top + 10, 9, 1, trim)
    })
    path('M-6 235V217Q0 209 6 217V235Z', ink)
    box(-4, 219, 8, 5, glass)
    box(-25, 232, 52, 4, ink)
    path('M-26 123H26L12 132H-13Z', ink)
    box(-15, 102, 31, 21, ink)
    box(-12, 103, 25, 17, '#ffbd50')
    path('M-19 101Q-4 97 0 86Q5 97 20 101Z', ink)
    path('M0 86Q5 97 20 101H8Z', roof)
    line(0, 90, 0, 75, ink, 1, 1.6)
    oval(0, 75, 1.8, 1.8, gold)
    tint(0, y, 86, 74, gold, 0.6)
    tint(0, y, 58, 28, gold, 0.76)
    box(-6, 105, 14, 10, '#fffde7')
    for (const u of [-12, -7, 8, 13]) line(u, 102, u, 121, ink, 0.67, 1.4)
    for (const v of [117, 123, 126]) line(-26, v, 26, v, ink)
    repeat(11, (i) => box(-26 + 5.1 * i, 116, 1.1, 10, ink))
    line(-25, 116, 25, 116, trim, 0.73, 0.8)
  })
  for (let u = 246; u < 395; u += 11) {
    const v = cliff(u)
    line(u, v, u, v - 7, ink, 0.94, 1.8)
    line(u, v - 5, u + 11, cliff(u + 11) - 5, ink, 0.83, 0.9)
  }
  path('M45 214L69 211L87 223L119 219L148 235H195L212 228L246 235V245H86Z', rock)
  for (let u = 0; u < 395; u += 0.85) {
    const v = cliff(u)
    const h = range(1, 7) * (0.8 + 0.55 * cos(u / 8))
    line(u, v + 2, u + h * 0.6, v - h, random() < 0.8 ? coast : gold, range(0.28, 0.8))
  }
  repeat(1200, () => {
    const u = range(0, 566)
    fleck(u, cliff(u) + gaussian() * 3, range(0.6, 2.5), random() < 0.2 ? gold : aqua, random() * 0.8)
  })
  tint(x - 76, 203, 62, 36, gold, 0.45)
  tint(x, y, 184, 123, gold, 0.31)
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
    for (const [base, crest, width, slope] of breakers) {
      transform(crest + 6 * sin(t + base), base, slope, () => ripples(t, 0, -6, width, 23, foam, 57))
    }
    ripples(t, 826, 274, 596, 77, fog)
    ripples(t, u, 311, 36, 42, sun, 58)
    ripples(t, 663 + turn * 65, 279, 110, 89, tone('#fff2cb', '#fff9de'), 119)
  }
}
