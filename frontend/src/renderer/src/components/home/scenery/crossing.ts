import { type Landscape, W, H, tau, wave, repeat } from '@/components/home/scenery/drawing'

const { cos, sin, abs, min, max } = Math

export const crossing: Landscape = (brush) => {
  const {
    transform,
    random,
    range,
    gaussian,
    tone,
    box,
    oval,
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
    twinkles,
    shootingStar,
    ridge,
    trees,
  } = brush
  const blue = tone('#354c94', '#95bee2')
  const ice = tone('#a3c7ff', '#e9f5ff')
  const sun = tone('#ffe4a6', '#ffc55b')
  const ink = tone('#0a1123', '#263e5d')
  fadeBand(275, 274, blue, 0.68)
  fadeBand(275, -150, ice, 0.62)
  tint(822, 246, 560, 218, tone('#6089db', '#ffc398'), 0.72)
  stars(840)
  tint(841, 119, 118, 120, sun, 0.29)
  oval(841, 119, 43, 43, tone('#fff1c8', '#ffad43'))
  repeat(1750, () => {
    const a = random() * tau
    const r = 43 + abs(gaussian() * 6)
    fleck(841 + cos(a) * r, 119 + sin(a) * r, range(0.6, 2), sun, random() * 0.57)
  })
  const back = ridge(
    [
      [0, 169],
      [105, 140],
      [167, 184],
      [270, 121],
      [307, 140],
      [398, 69],
      [425, 103],
      [447, 95],
      [518, 161],
      [571, 126],
      [633, 157],
      [677, 132],
      [761, 178],
      [867, 190],
      [959, 124],
      [981, 139],
      [1031, 96],
      [1090, 147],
      [1200, 108],
    ],
    1.24,
  )
  fillBelow(wave(back, 0, W, 1), tone('#2b467c', '#b3c9dd'))
  repeat(7900, () => {
    const x = random() * W
    const h = back(x)
    const d = random() ** 2 * max(0, 206 - h) * 0.8
    const bright = back(min(W, x + 6)) > h
    line(
      x,
      h,
      x - d * (0.23 + 0.48 * sin(x * 0.037 + d * 0.005) + 0.05 * gaussian()),
      h + d,
      bright ? tone('#8aaeea', '#fafbff') : tone('#45629a', '#cedae6'),
      range(0.14, 0.55),
      range(0.5, 2),
    )
  })
  fadeBand(247, 125, ice, 0.6)
  const mid = ridge(
    [
      [0, 112],
      [96, 175],
      [253, 199],
      [323, 173],
      [383, 207],
      [415, 198],
      [590, 244],
      [718, 216],
      [799, 190],
      [863, 226],
      [965, 158],
      [1102, 145],
      [1200, 116],
    ],
    0.8,
  )
  trees(mid, tone('#263a63', '#728fab'), 9)
  fadeBand(280, 113, tone('#708ab7', '#eabfa4'), 0.66)
  const bank = ridge(
    [
      [0, 176],
      [124, 175],
      [238, 229],
      [306, 222],
      [491, 279],
      [680, 330],
      [801, 277],
      [897, 256],
      [971, 211],
      [1042, 190],
      [1200, 156],
    ],
    0.76,
  )
  trees(bank, tone('#172949', '#4c6c8c'), 21)
  fadeBand(426, 179, tone('#506695', '#c1d4e2'), 0.48)
  repeat(570, () => {
    const x = random() * W
    if (sin(x * 0.04) < -0.25) return
    const y = 331 + cos(x * 0.014) * 30 + gaussian() * 9
    fleck(x, y, range(1.1, 2.8), sun, range(0.32, 0.98))
  })
  const rail = (x: number) => 245 + sin((x - 140) / 350) * 17
  const base = tone('#12192c', '#495873')
  repeat(12, (i) => {
    const x = i * 109 - 44
    const a = rail(x)
    const b = rail(x + 109)
    path(`M${x} ${a}l109 ${b - a}v215h-12V${b + 78}Q${x + 54} ${b - 20} ${x + 12} ${a + 78}V425h-12Z`, ink)
    path(
      `M${x} ${a + 200}V${a + 66}Q${x + 53} ${a - 18} ${x + 105} ${b + 66}V${b + 200}h-4V${b + 70}Q${x + 53} ${a - 19} ${x + 6} ${a + 70}v130Z`,
      base,
    )
    box(x - 5, a + 69, 17, 4, base)
  })
  path(wave(rail), ink, 1, 24)
  path(wave(rail), base, 1, 4)
  path(
    wave((x) => rail(x) - 14),
    sun,
    0.96,
    1.9,
  )
  repeat(11, (i) => {
    const x = i * 124 + 21
    const y = rail(x) - 14
    line(x, y, x, y - 51, ink, 1, 2.5)
    line(x, y - 48, x + 12, y - 48, ink)
    path(`M${x} ${y - 49}q62 22 124 ${rail(x + 124) - rail(x)}`, ink, 0.81, 1)
  })
  const foreground = sprite(W, H, () => {
    const near = ridge(
      [
        [0, 211],
        [91, 249],
        [181, 264],
        [310, 318],
        [481, 394],
        [591, 446],
        [720, 445],
        [863, 359],
        [955, 342],
        [1110, 234],
        [1200, 216],
      ],
      1,
    )
    trees(near, tone('#0c172a', '#254663'), 52)
    trees((x) => near(x) + 64, tone('#060c18', '#142d47'), 95)
  })
  const cars = Array.from({ length: 7 }, (_, i) =>
    sprite(190, 69, (ctx) => {
      ctx.translate(10, 44)
      box(0, -22, 74, 22, ink)
      box(1, -21, 73, 2, tone('#9d7b6a', '#d25e32'))
      box(0, -5, 74, 2, '#d4512c')
      box(71, -4, 8, 3, ink)
      if (i === 6) path('M70 0v-22q16 1 24 19v3Z', ink)
      repeat(8, (j) => {
        const u = 5 + j * 8.4
        box(u, -16, 6.7, 9, random() > 0.16 ? '#ffcf72' : '#ff8a31')
        box(u, -16, 6.7, 3, '#ffefad')
        if (random() < 0.59) oval(u + 3.2, -7, 1.8, random() * 4, '#5e3727')
      })
      tint(36, -11, 53, 26, '#ff8e2f', 0.51)
      if (i === 6) {
        path('M92 -6L175 -19V3Z', '#ffdf97', 0.12)
        star(92, -6, 4, '#fff5d7')
        tint(94, -6, 72, 24, '#ffae4b', 0.84)
      }
    }),
  )
  return (t) => {
    twinkles(t, 72)
    shootingStar(t + 11, 15, 766, 24, -0.27, tone('#fcebd8', '#708ac5'))
    const tail = ((998 + t * 18) % 1900) - 700
    cars.forEach((car, i) => {
      const x = tail + i * 77
      if (x > W || x < -180) return
      transform(x, rail(x) - 16, Math.atan2(rail(x + 77) - rail(x), 77), () => {
        stamp(car, -10, -44)
        if (i === 6) star(92, -6, 4.3, '#fff5d7', 0.75 + 0.24 * sin(t * 2.2))
      })
    })
    repeat(136, (i) => {
      const f = (i * 0.618 + t * 0.072) % 1
      const x = tail + 513 - 696 * f
      fleck(x, rail(x) - 16 + sin(76 * i + t) * 6 * f, 1.32 + (i % 3) * 0.52, '#ffc162', 0.38 * (1 - f))
    })
    stamp(foreground, 0, 0)
  }
}
