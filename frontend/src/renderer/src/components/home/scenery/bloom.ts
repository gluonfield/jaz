import { type Landscape, W, H, tau, smoothstep, repeat } from '@/components/home/scenery/drawing'

const { cos, sin, max, sqrt } = Math

export const bloom: Landscape = (brush) => {
  const { transform, random, range, gaussian, tone, oval, path, line, tint, fleck, star, stars, fadeBand, sprite, stamp } =
    brush
  const leaf = tone('#337b73', '#91bb91')
  const mint = tone('#78c9b0', '#3b8f78')
  const lime = tone('#e0e995', '#b9812f')
  const light = tone('#fff7cc', '#325b59')
  const green = tone('#193a40', '#577e6f')
  stars(410)
  fadeBand(H, 416, leaf, 0.54)
  tint(824, 365, 490, 328, mint, 0.37)
  tint(241, 280, 470, 268, leaf, 0.41)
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
    tint(x, y, r * 1.55, r * 1.55, mint, 0.32)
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
    oval(x, y, 0.1 * r, 0.1 * r, green)
    repeat(160, () => {
      const u = x + gaussian() * 0.12 * r
      const v = y + gaussian() * 0.12 * r
      fleck(u, v, range(1, 3), random() > 0.3 ? green : lime, 0.88)
    })
  }
  repeat(98, () => {
    const u = random() * W
    const v = 316 + gaussian() * 56
    const r = range(3, 19)
    oval(u, v, r, r, random() < 0.74 ? mint : lime, range(0.025, 0.09))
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
    [205, 181, 104, 1, 0.27],
    [962, 236, 73, 1],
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

  const violet = tone('#b3abff', '#6d57a0')
  repeat(63, () => {
    const x = random() * W
    const y = 367 + 33 * sin(x / 59) + gaussian() * 16
    const r = range(1.9, 5.2)
    line(x - 4, H, x, y, mint, 0.77)
    const c = random() < 0.6 ? violet : lime
    repeat(5, (i) => {
      const angle = i * tau / 5
      oval(x + r * cos(angle), y + r * sin(angle), r * 0.63, r * 0.7, c, 0.84)
    })
    oval(x, y, r * 0.48, r * 0.48, light)
  })

  const butterflies = [[846, 170, 0.87], [331, 241, 0.51]]
  const antennae = new Path2D('M-4 -15Q0 -14 0 -6Q0 -14 4 -15')
  const wing = sprite(30, 40, () => {
    path('M0 18Q5 4 24 2Q28 11 13 19Q23 25 13 34Q3 32 0 18Z', green)
    path('M2 18Q10 5 22 4Q21 17 2 18M2 20Q19 17 12 32Q4 29 2 20', mint)
    path('M2 18L20 7M2 18L16 15M1 19L11 30', light, 0.8, 0.85)
    oval(15, 11, 3, 2.6, green)
    oval(15, 11, 1.7, 1.6, lime)
    fleck(9, 24, 2.9, lime)
  })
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
        oval(0, 0, 1.5, 9, green)
        path(antennae, mint, 1, 1)
        const spread = 0.74 + 0.26 * sin(phase * 9)
        ctx.scale(spread, 1)
        stamp(wing, 0, -18)
        ctx.scale(-1, 1)
        stamp(wing, 0, -18)
      })
    }
    for (const [f, u, l, c, phase] of seeds) {
      const p = (f + t * (0.009 + 0.00065 * l)) % 1
      const x = 248 + 1000 * p
      const y = 145 + sin(p * 6 + phase) * (20 + 56 * u) + sin(t * 0.68 + phase) * 12
      const a = 0.85 * smoothstep(p * 10) * smoothstep((1 - p) * 8)
      seedling(x, y, 1.11 + 0.48 * sin(phase + t * 0.72), l, c, a)
    }
    for (const [x, y, phase] of lights) {
      const a = (0.5 + 0.5 * sin(phase + t * 1.2)) ** 4
      const u = x + 12 * sin(t * 0.46 + phase)
      const v = y + 8 * cos(t * 0.71 + phase)
      if (a > 0.7) star(u, v, 2 + 1.3 * a, lime, a * 0.81)
      else fleck(u, v, 2, lime, a)
    }
  }
}
