import { type Landscape, W, H, tau, wave, repeat } from '@/components/home/scenery/drawing'

const { cos, sin, min, max } = Math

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
  const polar = tone('#41ffce', '#28b4b9')
  fadeBand(275, 274, tone('#5452de', '#6e97e3'), 0.98)
  fadeBand(275, -150, ice, 0.62)
  const moon = 1040
  tint(moon, 201, 590, 186, tone('#a277ff', '#ffac92'), 0.77)
  tint(204, 125, 363, 159, polar, 0.36)
  stars(840)
  transform(0, 0, 0, (ctx) => {
    const light = ctx.createLinearGradient(0, 0, 0, -1)
    light.addColorStop(0, polar + '00')
    light.addColorStop(0.06, tone('#a6ffdf', '#009fbb'))
    light.addColorStop(0.18, polar)
    light.addColorStop(0.48, tone('#1acbcf88', '#45beeb77'))
    light.addColorStop(0.8, '#945dff44')
    light.addColorStop(1, '#aa44ff00')
    ctx.fillStyle = light
    for (let i = -60; i < W + 60; i += 0.5) {
      const x = i + 39 * sin(i / 51) + 9 * sin(i / 27)
      const y = 115 + 36 * sin(i / 84 + 1) + 23 * sin(i / 49) + 7 * cos(i / 21)
      const h = 99 + 47 * sin(i / 93) + 17 * cos(i / 12)
      transform(x, y, 0, () => {
        ctx.transform(1, 0, (x - 566) * 0.00027 * h, h, 0, 0)
        ctx.globalAlpha = range(0.12, 0.44) * (0.64 + 0.36 * cos(i / 57))
        ctx.fillRect(0, -1, 1.8, 1)
      })
    }
  })
  tint(moon, 119, 159, 158, sun, 0.63)
  oval(moon, 119, 36, 36, tone('#fff6dc', '#ffad43'))
  repeat(34, () => {
    const a = random() * tau
    const r = range(8, 30)
    const size = range(1.2, 6)
    oval(moon + r * cos(a), 119 + r * sin(a), size, size * 0.86, '#d59462', range(0.05, 0.16))
  })
  repeat(9, () => {
    const v = range(129, 162)
    tint(moon + gaussian() * 60, v, range(38, 145), range(1, 5), sun, 0.53)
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
      [867, 123],
      [904, 141],
      [938, 110],
      [1003, 175],
      [1059, 187],
      [1130, 129],
      [1176, 142],
      [1200, 108],
    ],
    1.24,
  )
  fillBelow(wave(back, 0, W, 1), tone('#182859', '#91a8cf'))
  const snow = tone('#87f2ff', '#f8ffff')
  for (let x = 0; x < W; x += range(1, 6)) {
    const h = back(x)
    const d = max(0, 222 - h)
    const facing = back(min(W, x + 10)) > h
    const dx = d * (0.29 * sin(x / 46) + (facing ? 0.42 : -0.42))
    const edge = new Path2D()
    edge.moveTo(x, h)
    edge.lineTo(x + range(4, 17), h + range(1, 12))
    for (const offset of [8, 0]) {
      repeat(13, (i) => {
        const f = offset ? i / 13 : 1 - i / 13
        edge.lineTo(x + f * dx + offset + gaussian() * 4, h + d * f)
      })
    }
    path(edge, facing ? snow : blue, range(0.25, 0.84))
  }
  fadeBand(248, 159, tone('#6675c5', '#f1c6b0'), 0.92)
  tint(moon, 199, 268, 93, sun, 0.59)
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
      [965, 179],
      [1102, 165],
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
  const base = tone('#222c46', '#536582')
  const valley = (x: number) => 339 + cos(x * 0.018) * 18 + sin(x * 0.041) * 7
  fillBelow(wave(valley), tone('#1b2845', '#607ba0'))
  for (let x = 160; x < 1100; x += range(5, 16)) {
    const y = valley(x)
    const h = range(7, 21)
    box(x, y - h, 11, h + 10, base)
    path(`M${x - 2} ${y - h}l7 -6 8 6Z`, ink)
    for (const dx of [2, 7]) box(x + dx, y - h + 3, 1.9, 3, sun, range(0.35, 1))
  }
  trees((x) => valley(x) + 12 + 4 * sin(x / 10), tone('#152139', '#496880'), 12)
  fadeBand(420, 117, blue, 0.72)
  tint(655, 334, 430, 113, tone('#ffa86c', '#ffd89e'), 0.38)
  const rail = (x: number) => 245 + sin((x - 140) / 350) * 17
  repeat(12, (i) => {
    const x = i * 109 - 44
    const a = rail(x)
    const b = rail(x + 109)
    transform(x, a, 0, (ctx) => {
      const pier = new Path2D(`M0 0L109 ${b - a}V205H96V78Q54 -20 13 78V205H0Z`)
      path(pier, ink)
      ctx.clip(pier)
      repeat(32, (row) => {
        for (let u = -9 * (row % 2); u < 109; u += 18) {
          box(u, row * 6.4, 17, 5.8, ice, range(0.03, 0.135))
        }
      })
      path('M9 79Q54 -33 100 79', base, 1, 8)
      path('M6 79Q54 -41 103 79', ice, 0.28, 1)
      path('M49 20H60L58 30H51Z', ice, 0.34)
      for (const u of [0, 96]) {
        box(u, 77, 13, 126, ink, 0.4)
        box(u, 77, 13, 3, base)
        line(u + 1, 78, u + 1, 192, ice, 0.24)
      }
    })
  })
  path(wave(rail), ink, 1, 24)
  path(wave(rail), base, 1, 4)
  path(
    wave((x) => rail(x) - 14),
    sun,
    0.96,
    1.9,
  )
  for (let x = 0; x < W; x += 6) {
    const y = rail(x)
    line(x, y - 10, x, y - 3, ice, 0.39)
  }
  path(wave((x) => rail(x) - 10), ice, 0.45, 1)
  path(wave((x) => rail(x) + 9), ice, 0.31, 1.4)
  repeat(11, (i) => {
    const x = i * 124 + 21
    const y = rail(x) - 14
    line(x, y, x, y - 51, ink, 1, 2.5)
    line(x, y - 48, x + 12, y - 48, ink)
    line(x, y - 35, x + 10, y - 48, ink, 1, 1.5)
    if (i % 3 === 1) {
      box(x - 3, y - 31, 7, 12, ink)
      oval(x + 0.5, y - 27, 1.9, 1.9, '#ff7544')
      tint(x, y - 27, 15, 15, '#ff6432', 0.52)
    }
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
      box(9, -24, 11, 2, base)
      box(46, -24, 17, 2, base)
      for (const u of [9, 15, 58, 64]) oval(u, 0, 2.5, 2.5, ink)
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
      tint(36, -11, 52, 32, '#ff8e2f', 0.41)
      if (i === 6) {
        path('M75 -18Q82 -16 86 -10H75Z', '#ffc678')
        line(74, -5, 90, -5, '#eb7348', 1, 2)
        path('M92 -6L175 -19V3Z', '#ffdf97', 0.12)
        star(92, -6, 4, '#fff5d7')
        tint(94, -6, 72, 24, '#ffae4b', 0.84)
      }
    }),
  )
  return (t) => {
    tint(138 + 85 * sin(t * 0.23), 78, 194, 84, polar, 0.13 + 0.11 * cos(t * 0.49))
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
    repeat(115, (i) => {
      const y = (i * 137.3 + t * (9 + i % 8)) % H
      const x = (i * 73.9 + t * 9 + 9 * sin(i + t * 0.71)) % W
      oval(x, y, 0.6 + i % 3, 0.6 + i % 3, ice, 0.21 + 0.19 * cos(i + t))
    })
  }
}
