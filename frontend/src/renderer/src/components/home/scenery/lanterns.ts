import { type Landscape, W, tau, smoothstep, wave, repeat } from '@/components/home/scenery/drawing'

const { sin, abs } = Math

export const lanterns: Landscape = (brush) => {
  const {
    transform,
    random,
    range,
    tone,
    box,
    oval,
    path,
    line,
    tint,
    fleck,
    stars,
    fadeBand,
    fillBelow,
    sprite,
    stamp,
    ripples,
    twinkles,
    ridge,
  } = brush
  const roof = tone('#151123', '#493549')
  const red = tone('#ff8051', '#ce4233')
  const flame = tone('#ffd57f', '#ef7a2e')
  const pale = tone('#fff4b2', '#fff2b2')
  fadeBand(316, 315, tone('#702b59', '#f7c7bb'), 0.83)
  fadeBand(323, 177, tone('#f35943', '#ffc47e'), 0.8)
  tint(673, 290, 627, 242, red, 0.58)
  stars(610)
  const hills = ridge(
    [
      [0, 206],
      [172, 246],
      [274, 221],
      [521, 301],
      [605, 276],
      [738, 312],
      [926, 252],
      [1021, 272],
      [1091, 231],
      [1200, 220],
    ],
    0.8,
  )
  fillBelow(wave(hills), tone('#492344', '#ba7b77'))
  fadeBand(316, 68, tone('#ef6753', '#f3b786'), 0.55)
  function temple(x: number, y: number, s: number, levels: number) {
    transform(x, y, 0, (ctx) => {
      ctx.scale(s, s)
      box(-26, -42, 52, 43, roof)
      repeat(levels, (i) => {
        const w = 56 - i * 5
        const h = -28 - i * 32
        box(-w * 0.56, h - 38, w * 1.12, 39, roof)
        repeat(6, (j) => box(-w * 0.49 + w * 0.172 * j, h - 8, 3.8, 10, random() > 0.19 ? flame : red, 0.88))
        transform(0, h - 10, 0, (ctx) => {
          ctx.scale(w / 56, 1)
          const eave = 'M-58 -5Q-35 3 0 -26Q35 3 58 -5L48 3Q0 9 -48 3Z'
          path(eave, roof)
          path('M-58 -5Q-35 3 0 -26Q35 3 58 -5', red, 0.74, 1)
          for (const z of [-46, 46]) {
            line(z, 3, z, 10, roof)
            oval(z, 12, 1.8, 3, flame)
          }
        })
      })
      const top = -28 - 32 * levels
      box(-1.3, top - 27, 2.6, 26, roof)
      repeat(4, (j) => oval(0, top - j * 4 - 5, 5 - j, 1.4, roof))
    })
  }
  repeat(97, () => {
    const u = random() * W
    const h = range(5, 22) + 52 * abs(u / 600 - 1) ** 2
    box(u, 322 - h, 34, h, roof)
    for (let j = 0; j < 3; j++) box(u + 5 + j * 9, 322 - h * 0.7, 3, 4, flame, random() * 0.94)
  })
  temple(1020, 313, 0.93, 5)
  temple(910, 317, 0.56, 3)
  temple(1154, 304, 0.91, 1)
  temple(263, 315, 0.56, 2)
  temple(140, 314, 0.84, 1)
  box(0, 319, W, 107, tone('#241327', '#c2776b'))
  fadeBand(320, -102, roof, 0.81)
  repeat(4100, () => {
    const u = random() * W
    const v = random() ** 1.7
    const band = abs(sin(u * 0.027 + v * 0.4))
    const hit = band > 0.94 && random() < 0.58
    box(
      u,
      321 + v * 106,
      range(0.5, 4 + 23 * v),
      range(0.45, 1.8),
      hit ? flame : random() > 0.5 ? red : roof,
      range(0.05, 0.76) * (1 - v * 0.67),
    )
  })
  const lantern = sprite(144, 160, (ctx) => {
    ctx.translate(72, 80)
    tint(0, 0, 70, 79, red, 0.66)
    const body = 'M-17 -17Q-14 -28 0 -27T17 -17L14 11Q13 17 9 20H-9Q-14 16 -14 10Z'
    path(body, tone('#ed5734', '#c23529'))
    path('M-16 -17Q-6 -13 0 -15T16 -17L11 12L6 19H-7L-12 11Z', tone('#ff8a39', '#f76823'))
    path('M-8 -15Q0 -14 8 -15L6 17H-7Z', tone('#ffb13d', '#ff9330'))
    line(-12, -20, -7, 16, '#ffdf83', 0.89, 0.85)
    line(11, -22, 6, 16, '#ffdf83', 0.89, 0.85)
    tint(0, 11, 20, 23, '#fff271', 1)
    oval(0, 12, 5, 6, pale)
    oval(0, 19, 9.7, 2.1, tone('#b44324', '#9f3020'))
    oval(0, 18, 7.9, 1.1, pale)
  })
  const floats = [
    [26, 187, 0.84, -0.14],
    [91, 268, 0.44, 0.15],
    [191, 119, 1.7, -0.19],
    [312, 185, 0.68, 0.16],
    [445, 221, 0.31, 0.12],
    [534, 128, 0.39, -0.18],
    [691, 189, 1.12, 0.19],
    [765, 68, 0.63, -0.16],
    [872, 219, 0.42, 0.13],
    [1097, 97, 0.43, 0.28],
    [1180, 159, 0.61, -0.32],
    [379, 63, 0.39, 0.05],
    [560, 269, 0.36, -0.13],
  ]
  repeat(650, () => {
    const u = random() * W
    const v = 315 - random() ** 2 * 154
    fleck(u, v, range(0.48, 2.35), random() > 0.6 ? flame : red, range(0.26, 0.89))
  })
  const sparks = Array.from({ length: 615 }, () => [random() * W, random(), range(0.3, 2.86), range(0, tau)])
  return (t) => {
    twinkles(t, 66)
    for (const [x, f, d, phase] of sparks) {
      const u = (f + t * (0.0093 + 0.007 * d)) % 1
      const h = u * u * (182 + 68 * sin(phase))
      fleck(
        x + 12 * sin(phase + t * 0.46 + u),
        316 - h,
        d,
        d < 1.46 ? red : flame,
        sin(u * Math.PI) * (0.63 + 0.32 * sin(phase + t * 1.83)),
      )
    }
    floats.forEach(([x, y, s, tilt], i) => {
      const u = (319 - y + t * (2.1 + s * 3)) % 319
      const v = 319 - u
      const a = smoothstep(u / 57) * smoothstep(v / (37 * s + 12))
      const f = t * 0.42 + i * 3.7
      const size = s * (0.94 + 0.06 * sin(u / 94))
      transform(x + sin(f * 0.67) * 13 + 17 * sin(u * 0.023 + i), v, tilt + sin(f) * 0.092, (ctx) => {
        ctx.scale(size, size)
        stamp(lantern, -72, -80, a)
        oval(0, 12, 7, 7, '#fff9bf', a * (0.29 + 0.19 * sin(f * 5.2)))
      })
    })
    ripples(t, 590, 322, 1156, 92, flame, 273)
  }
}
