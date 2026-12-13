import { type Landscape, W, H, tau, smoothstep, repeat } from '@/components/home/scenery/drawing'

const { cos, sin, max, sqrt } = Math

export const bloom: Landscape = (brush) => {
  const { transform, random, range, gaussian, tone, oval, path, line, tint, fleck, star, stars, fadeBand, sprite, stamp } =
    brush
  const leaf = tone('#176b81', '#529c97')
  const mint = tone('#56eccf', '#218877')
  const lime = tone('#fbda6c', '#bc7630')
  const light = tone('#fffad0', '#31605f')
  const green = tone('#091734', '#345078')
  const violet = tone('#bc8dff', '#7950bb')
  const blue = tone('#344ed7', '#9e8aec')
  const cyan = tone('#62faff', '#00a9c5')
  fadeBand(H, H, blue, 0.81)
  tint(778, 181, 514, 252, blue, 0.74)
  tint(519, 237, 609, 246, mint, 0.58)
  const trunk = new Path2D('M-16 372Q-3 190 -7 94Q-9 32 -49 9Q-27 14 -9 39L-5 -68Q-4 14 5 47Q17 25 41 21Q4 43 4 93Q7 264 17 372')
  for (let x = -50; x < W + 50; x += range(27, 79)) {
    const y = range(51, 136)
    const shade = range(0.06, 0.26)
    transform(x, y, range(-0.15, 0.15), (ctx) => {
      ctx.scale(range(0.48, 1.78), 1)
      path(trunk, green, shade)
      repeat(48, () => {
        const r = range(5, 22)
        oval(gaussian() * 42, gaussian() * 24, r, r * 0.8, green, shade * 0.46)
      })
    })
  }
  fadeBand(0, -227, tone('#080b18', '#fbfcff'), 0.99)
  repeat(14, () => {
    const x = range(0, W)
    transform(x, 227, 0.52, () => tint(0, 0, range(11, 73), 217, cyan, range(0.05, 0.21)))
  })
  stars(410)
  tint(871, 222, 285, 236, violet, 0.54)
  tint(163, 207, 264, 244, '#fe853f', 0.36)
  fadeBand(H, 167, green, 0.92)
  function seedling(x: number, y: number, angle: number, l: number, color: string, a = 1) {
    transform(x, y, angle, () => {
      line(0, 0, 0, l, color, a, 1)
      oval(0, l, 1.25, 3.2, lime, a)
      repeat(11, (i) => {
        const theta = (i - 5) * 0.24
        const d = l * (0.59 + 0.13 * cos(13 * i + l))
        line(0, 0, d * sin(theta), -d * cos(theta), color, a * 0.79, 0.65)
      })
    })
  }
  function flower(x: number, y: number, r: number, depth: number, cut = 0) {
    const c = depth ? light : mint
    const d = x < 600 ? -1 : 1
    const stalk = `M${x + d * 69} 424Q${x - d * 24} ${y + 146} ${x} ${y}`
    path(stalk, depth ? green : leaf, 1, depth ? 6 : 4)
    path(stalk, depth ? mint : lime, 0.79, 1.58)
    tint(x, y, r * 1.56, r * 1.56, depth ? lime : mint, depth ? 0.51 : 0.29)
    repeat(550, (i) => {
      const t = range(0, tau)
      if (cut && cos(t + 0.56) > 1 - cut * (0.6 + random() * 0.8) && random() > 0.21) return
      const l = r * sqrt(1 - random() ** 2) * range(0.91, 1.05)
      const u = x + cos(t) * l
      const v = y + sin(t) * l
      line(x, y, u, v, c, range(0.09, 0.44), range(0.48, 1.21))
      if (i % 2 === 0 && depth && l > r * 0.69)
        seedling(u, v, t + Math.PI / 2, range(0.086, 0.218) * r, random() > 0.29 ? light : lime, 0.63)
      fleck(u, v, range(0.88, 3), c, range(0.41, 0.95))
    })
    tint(x, y, r * 0.94, r * 0.94, depth ? '#ff8a37' : leaf, 0.69)
    oval(x, y, 0.1 * r, 0.1 * r, green)
    repeat(160, () => {
      const u = x + gaussian() * 0.12 * r
      const v = y + gaussian() * 0.12 * r
      fleck(u, v, range(1, 3), random() > 0.3 ? green : lime, 0.88)
    })
  }
  repeat(98, () => {
    const u = random() * W
    const v = 278 + gaussian() * 58
    const r = range(3, 19)
    oval(u, v, r, r, random() < 0.74 ? mint : lime, range(0.037, 0.18))
  })
  repeat(360, () => {
    const x = random() * W
    const y = H - range(23, 145)
    const c = random() < 0.15 ? lime : mint
    const u = x + range(-48, 47)
    path(`M${x} 423Q${x} ${y + 38} ${u} ${y}`, c, range(0.2, 0.65), range(0.6, 1.8))
    oval(u, y, range(0.5, 2), range(3, 14), c, 0.53)
  })
  repeat(86, () => {
    const x = random() * W
    transform(x, H, range(-0.68, 0.68), (ctx) => {
      const h = range(37, 109)
      ctx.scale(h / 90, h / 90)
      path('M0 2Q-20 -43 13 -89Q16 -35 0 2', random() < 0.6 ? green : leaf, 0.87)
      path('M0 2Q-3 -43 13 -89', mint, 0.76, 1)
      repeat(5, (i) => line(i, -20 - i * 9, 9, -32 - i * 9, mint, 0.55, 0.7))
      if (random() < 0.35) oval(10, -76, 1.4, 2, light, 0.92)
    })
  })
  const flowers = [
    [65, 249, 63, 0],
    [383, 281, 42, 0],
    [1137, 253, 56, 0],
    [806, 294, 41, 0],
    [163, 207, 99, 1, 0.27],
    [977, 256, 73, 1],
    [486, 312, 54, 1],
  ].map(([x, y, r, d, cut]) => {
    const w = max(112, r * 1.48)
    const img = sprite(w * 2, H - y + w + 9, (ctx) => {
      ctx.translate(w - x, w - y)
      flower(x, y, r, d, cut)
    })
    return [x, y, x + (x < 600 ? -69 : 69), w, img] as const
  })
  repeat(8300, () => {
    const x = random() * W
    const y = 437 + gaussian() * 54 + (sin(x * 0.013) - 1) * 23
    fleck(x, y, range(0.51, 2.67), random() > 0.64 ? mint : green, range(0.17, 0.97))
  })

  repeat(104, () => {
    const x = random() * W
    const y = 367 + 33 * sin(x / 59) + gaussian() * 16
    const r = range(1.9, 7.3)
    line(x - 4, H, x, y, mint, 0.77)
    const c = random() < 0.83 ? violet : lime
    tint(x, y, r * 5, r * 5, c, 0.62)
    repeat(5, (i) => {
      const angle = i * tau / 5
      oval(x + r * cos(angle), y + r * sin(angle), r * 0.63, r * 0.7, c, 0.84)
    })
    oval(x, y, r * 0.48, r * 0.48, light)
  })

  const butterflies = [[1082, 113, 1.26], [342, 226, 0.71], [874, 229, 0.52], [699, 279, 0.37]]
  const antennae = new Path2D('M-7 -23Q0 -20 0 -6Q0 -20 7 -23')
  const halo = sprite(176, 176, () => tint(88, 88, 86, 86, cyan, 0.54))
  const wing = sprite(56, 82, (ctx) => {
    ctx.translate(1, 39)
    const contour = 'M0 0Q8 -24 47 -36Q46 -12 22 1Q41 6 18 18L24 35L12 22Q0 19 0 0Z'
    path(contour, green)
    path(contour, cyan, 0.93, 1.4)
    path('M2 -1Q14 -22 43 -33Q28 -8 2 -1M3 2Q38 -4 16 16Q10 24 3 2', cyan)
    path('M2 0Q19 -5 43 -32Q36 -9 20 -2L3 2Q23 7 16 16Z', blue, 0.91)
    path('M2 0L33 -23M2 0L40 -27M2 0L33 -12M2 2L24 6M2 2L14 18', green, 0.73, 0.9)
    repeat(6, (i) => oval(23 + i * 4, -5 - i * 2 - i * i * 0.6, 1, 1.36, light))
    oval(18, 8, 3, 3, green)
    oval(18, 8, 1.72, 1.72, lime)
    tint(13, -6, 24, 29, cyan, 0.48)
  })
  const glow = sprite(48, 48, () => tint(24, 24, 24, 24, lime, 0.77))
  const seeds = Array.from(
    { length: 31 },
    () => [random(), random(), range(7, 23), random() > 0.25 ? light : lime, range(0, tau)] as const,
  )
  const lights = Array.from({ length: 85 }, () => [random() * W, range(72, H), random() * 6.28])
  return (t) => {
    for (const [x, y, root, w, img] of flowers) {
      const breeze = 0.023 * sin(0.82 * t - x * 0.005) + 0.01 * sin(t * 1.4 + x * 0.004)
      transform(root, H, breeze, () => {
        stamp(img, x - root - w, y - H - w)
      })
    }
    for (const [x, y, size] of butterflies) {
      const phase = t + x
      const u = x + 34 * sin(phase * 0.53)
      const v = y + 19 * sin(phase) + 5 * sin(phase * 3.4)
      transform(u, v, 0.55 * cos(phase), (ctx) => {
        ctx.scale(size, size)
        stamp(halo, -88, -88)
        oval(0, 0, 1.5, 9, green)
        path(antennae, mint, 1, 1)
        const spread = 0.74 + 0.26 * sin(phase * 9)
        ctx.scale(spread, 1)
        stamp(wing, 0, -39)
        ctx.scale(-1, 1)
        stamp(wing, 0, -39)
      })
    }
    for (const [f, u, l, c, phase] of seeds) {
      const p = (f + t * (0.009 + 0.00065 * l)) % 1
      const x = 209 + 1000 * p
      const y = 145 + sin(p * 6 + phase) * (20 + 56 * u) + sin(t * 0.68 + phase) * 12
      const a = 0.85 * smoothstep(p * 10) * smoothstep((1 - p) * 8)
      seedling(x, y, 1.11 + 0.48 * sin(phase + t * 0.72), l, c, a)
    }
    for (const [x, y, phase] of lights) {
      const a = (0.5 + 0.5 * sin(phase + t * 1.2)) ** 4
      const u = x + 12 * sin(t * 0.46 + phase)
      const v = y + 8 * cos(t * 0.71 + phase)
      stamp(glow, u - 24, v - 24, a)
      if (a > 0.7) star(u, v, 2 + 1.3 * a, lime, a * 0.81)
      else fleck(u, v, 2, lime, a)
    }
  }
}
