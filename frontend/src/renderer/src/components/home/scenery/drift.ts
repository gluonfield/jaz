import { type Landscape, W, H, repeat, wave } from '@/components/home/scenery/drawing'

const { cos, sin } = Math

export const drift: Landscape = (brush) => {
  const {
    tone,
    range,
    random,
    gaussian,
    transform,
    box,
    oval,
    line,
    path,
    fleck,
    tint,
    stars,
    twinkles,
    fadeBand,
    fillBelow,
    sprite,
    stamp,
  } = brush
  const ink = tone('#16142e', '#37304b')
  const gold = tone('#ffd88f', '#f49456')
  const haze = tone('#ff744e', '#ffac78')
  fadeBand(252, 250, tone('#a645b4', '#9a99e8'), 0.92)
  fadeBand(252, 179, haze, 1)
  stars(650)
  tint(366, 224, 571, 206, gold, 1)
  const rim = tone('#ffab6d', '#ffe4ae')
  const cloud = tone('#573a83', '#b698d6')
  const rose = tone('#dc5981', '#ff9792')
  function bank(x: number, y: number, width: number, height: number) {
    const puffs = Array.from({ length: 55 }, () => {
      const offset = range(-1, 1)
      const r = range(0.07, 0.28) * height * (1 - offset ** 2)
      return { u: x + width * offset, v: y - r * range(0.7, 2.9), r }
    }).sort((a, b) => a.v - b.v)
    const shade = x > 366 ? 1 : -1
    for (const { u, v, r } of puffs) {
      tint(u, v, r * 2.3, r * 1.86, rose, 0.58)
      const edge = Array.from({ length: 35 }, () => {
        const angle = range(-3.3, 0.3)
        const size = range(0.09, 0.46) * r
        const d = r - size * 0.63
        return { a: u + d * cos(angle) * 1.27, b: v + d * sin(angle), size }
      })
      for (const { a, b, size } of edge) oval(a, b, size, size, rim, 0.85)
      for (const { a, b, size } of edge) {
        oval(a + 0.76 * shade, b + 0.76, size, size, rose, 0.86)
        oval(a + shade * 2, b + 2, size, size, cloud, 0.73)
      }
      oval(u, v + 0.21 * r, r * 1.14, r * 0.96, cloud, 0.93)
      tint(u, v + r, 2.9 * r, 1.7 * r, cloud, 0.92)
      tint(u - r * shade * 0.3, v, 2 * r, r * 1.43, rose, 0.61)
    }
    repeat(76, () => {
      const offset = range(-1, 1)
      const u = x + width * offset
      const v = y + range(-0.36, 0.12) * height * (1 - offset ** 2)
      oval(u, v, range(14, 93), range(0.5, 6), random() < 0.32 ? rose : cloud, range(0.11, 0.51))
    })
    tint(x, y + 4, width * 1.66, height * 0.61, haze, 0.98)
  }
  bank(630, 194, 173, 57)
  bank(1090, 199, 311, 144)
  bank(10, 191, 302, 146)
  tint(366, 225, 271, 148, gold, 0.92)
  oval(366, 216, 32, 32, tone('#fffbd8', '#fff8ce'))
  repeat(42, () => {
    const x = range(0, W)
    const y = range(178, 245)
    oval(x, y, range(26, 163), range(0.8, 2.6), random() < 0.5 ? gold : rose, range(0.12, 0.38))
  })
  const hills = [tone('#945b84', '#d9999d'), tone('#5a4378', '#a482ac'), tone('#372c5a', '#746595')]
  hills.forEach((color, i) => {
    const slope = (x: number) => 227 + i * 24 + 16 * sin(x / 93 + i * 3) + 7 * cos(x / 43 + i) + range(-1, 1)
    fillBelow(wave(slope), color)
    fadeBand(277 + 24 * i, 58, haze, 0.52)
  })

  tint(364, 227, 359, 151, '#ff9354', 0.62)
  tint(362, 216, 186, 22, '#fff4a8', 0.57)
  function cypress(x: number, y: number, h: number) {
    line(x, y, x, y - h, ink, 1, h / 28)
    repeat(47, () => {
      const f = range(0.12, 0.95)
      const r = h * 0.062 * sin(f * 3.1)
      oval(x + gaussian() * r * 0.28, y - f * h, r, h * 0.065, ink)
    })
  }
  const hill = (x: number) => 302 + 15 * sin(x / 76) + 9 * cos(x / 143)
  const wall = tone('#694462', '#e59c78')
  const glass = tone('#ffdf8a', '#624564')
  for (let x = 617; x < 871; x += range(9, 17)) {
    const y = hill(x)
    const h = range(11, 23)
    if (random() < 0.32) cypress(x, y, h * 1.6)
    box(x, y - h, 19, h + 7, wall)
    box(x + 12, y - h, 7, h + 7, ink, 0.58)
    path(`M${x - 2} ${y - h}l6 -6h12l6 6Z`, ink)
    for (const dx of [3, 8, 15]) box(x + dx, y - h + 4, 2, 4, glass, range(0.4, 1))
  }
  transform(757, hill(757), 0, () => {
    box(-8, -48, 16, 51, ink)
    box(-7, -48, 9, 48, wall)
    path('M-11 -48L0 -69L11 -48Z', ink)
    line(0, -65, 0, -74, ink)
    for (const x of [-5, 0, 5]) box(x - 1.4, -43, 2.8, 8, glass)
    box(-10, -33, 20, 2, ink)
    oval(-1, -25, 4, 4, glass)
    path('M-1 -28V-25L1 -24', ink, 0.84, 0.85)
  })
  for (const x of [23, 44, 72, 183, 193, 489, 593, 602, 888, 897, 1128, 1146, 1182]) {
    cypress(x, hill(x) + 4, range(23, 74))
  }
  fillBelow(wave(hill), tone('#352345', '#7c6176'))
  repeat(860, () => {
    const x = range(0, W)
    const y = hill(x) + random() ** 2 * 19
    oval(x, y, range(1, 5), range(1, 3), ink, range(0.15, 0.57))
    if (random() < 0.1) fleck(x, y, range(0.7, 1.9), gold, 0.72)
  })
  tint(362, 296, 396, 61, rose, 0.41)
  tint(757, 279, 175, 51, gold, 0.23)
  const field = (x: number) => 337 + 10 * sin(x / 125) + 6 * sin(x / 59)
  fillBelow(wave(field), ink)
  const purple = tone('#6754a5', '#8871b9')
  const petals = tone('#ca95eb', '#f1b6f4')
  const furrow = (row: number, depth: number) => 594 + (26 + 80 * depth) * row - 128 * depth ** 2
  const ground = (x: number, depth: number) => field(x) * (1 - depth) + H * depth
  for (let row = -23; row <= 24; row++) {
    for (const edge of [0.43, 0.17]) {
      const band = new Path2D()
      for (const offset of [-0.43, edge]) {
        for (let i = 0; i <= 32; i++) {
          const depth = offset < 0 ? i / 32 : 1 - i / 32
          const x = furrow(row + offset, depth)
          band.lineTo(x, ground(x, depth))
        }
      }
      path(band, purple, 0.57)
    }
    repeat(460, () => {
      const depth = random()
      const x = furrow(row + range(-0.46, 0.25), depth)
      if (x < 0 || x > W) return
      const y = ground(x, depth) + gaussian() * 2.4
      fleck(x, y, range(0.7, 2.1 + depth * 2.6), random() < 0.05 ? gold : petals, range(0.25, 0.84))
    })
  }

  tint(297, 341, 423, 86, '#ff8460', 0.4)
  fadeBand(H, 82, ink, 0.51)

  function panel(left: number, right: number) {
    const p = new Path2D()
    p.moveTo(9 * left, -63)
    p.bezierCurveTo(45 * left, -60, 66 * left, -39, 66 * left, -6)
    p.bezierCurveTo(66 * left, 27, 23 * left, 54, 11 * left, 74)
    p.lineTo(11 * right, 74)
    p.bezierCurveTo(23 * right, 54, 66 * right, 27, 66 * right, -6)
    p.bezierCurveTo(66 * right, -39, 45 * right, -60, 9 * right, -63)
    p.closePath()
    return p
  }

  function balloon(color: string, stripe: string) {
    return sprite(150, 190, (ctx) => {
      ctx.translate(75, 73)
      for (const side of [-1, 1]) {
        line(side * 18, 62, side * 5, 94, ink, 1, 1.5)
        line(side * 9, 70, side * 4, 94, ink)
      }
      box(-9, 91, 18, 11, ink)
      box(-10, 90, 20, 3, '#b9693d')
      for (let x = -7; x < 8; x += 4) box(x, 93, 2, 7, '#925237')
      box(-9, -65, 18, 4, ink)
      ctx.clip(panel(-1, 1))
      box(-67, -64, 134, 140, color)
      const rib = (i: number) => sin((i / 9 - 0.5) * Math.PI)
      repeat(9, (i) => {
        const p = panel(rib(i), rib(i + 1))
        if (i % 2 === 1) path(p, stripe)
        path(p, ink, 0.28, 1.5)
      })
      const belt = new Path2D('M-66 0Q0 28 66 0')
      path(belt, ink, 0.78, 14)
      path(belt, '#ffd383', 1, 10)
      path(belt, color, 1, 7)
      repeat(11, (i) => {
        const x = (i - 5) * 12
        path(`M${x} ${10 - x * x / 311}l4 4 -4 4 -4 -4Z`, stripe)
      })
      const shade = ctx.createLinearGradient(-66, -25, 66, 9)
      shade.addColorStop(0, '#fff3ad')
      shade.addColorStop(0.13, '#ffac5a77')
      shade.addColorStop(0.34, '#ffbd6100')
      shade.addColorStop(0.93, '#25123bee')
      shade.addColorStop(1, '#7a2f54d9')
      ctx.globalAlpha = 1
      ctx.fillStyle = shade
      ctx.fillRect(-67, -64, 134, 140)
      tint(-14, 52, 55, 73, '#ff7524', 0.69)
      box(-15, 67, 30, 8, color)
    })
  }
  const coral = balloon('#e04c42', '#ffe1a2')
  const teal = balloon('#177486', '#ffbf66')
  const light = sprite(112, 112, () => tint(56, 56, 55, 55, '#ffac39', 1))
  const fleet = [
    [81, 184, 0.23, coral],
    [268, 191, 0.31, coral],
    [825, 189, 0.27, teal],
    [145, 154, 0.67, teal],
    [1063, 143, 1.04, coral],
  ] as const
  return (t) => {
    twinkles(t, 138)
    for (const [x, y, size, image] of fleet) {
      const phase = t * 0.29 + x
      const fire = (0.5 + 0.5 * sin(phase * 2)) ** 6
      transform(x + 12 * sin(phase * 0.46), y + 7 * sin(phase), 0.034 * sin(phase * 1.56), (ctx) => {
        ctx.scale(size, size)
        stamp(image, -75, -73)
        stamp(light, -56, 11, fire)
        oval(0, 79, 2, 6, '#ffeb90', fire)
      })
    }
  }
}
