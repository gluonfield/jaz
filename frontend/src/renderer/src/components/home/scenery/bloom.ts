import { type Landscape, type Frame, W, H, tau, repeat, wave, smoothstep } from '@/components/home/scenery/drawing'

const { sin, cos, sqrt } = Math

export const bloom: Landscape = (brush) => {
  const {
    tone,
    line,
    oval,
    path,
    tint,
    range,
    random,
    gaussian,
    transform,
    sprite,
    stamp,
    fadeBand,
    fleck,
    fillBelow,
  } = brush
  const ink = tone('#78ab91', '#426458')
  const deep = tone('#183e3f', '#83aaa0')
  const meadow = tone('#33756e', '#b6cbb6')
  const mist = tone('#78cdb6', '#e1ebd6')
  const tip = tone('#fffadc', '#395f59')
  const straw = tone('#e8ce89', '#b27939')
  const pollen = tone('#ffe6a4', '#bd8128')
  const heart = tone('#182e2c', '#53452c')
  const grass = tone('#8ac8a6', '#668e81')
  const cream = tone('#fbefc7', '#fff5d7')
  fadeBand(H, 415, deep, 0.78)
  tint(316, 303, 562, 263, meadow, 0.42)
  tint(872, 365, 478, 312, mist, 0.31)
  tint(690, 352, 362, 163, straw, 0.19)
  const field = (x: number) => 326 + 19 * sin(x * 0.007 - 2) + 20 * sin(x * 0.0031 + 0.84) - 31 * (x / 600 - 1) ** 2
  fillBelow(wave(field), meadow, 0.28)
  for (let i = 0; i < 260; i++) {
    const x = range(-50, 1230)
    const h = (0.32 + 0.68 * random()) * (85 + 65 * (x / 600 - 1) ** 2)
    const y = range(373, 425)
    const r = range(11, 41)
    const p = new Path2D()
    p.moveTo(x, y)
    p.quadraticCurveTo(x + r * 0.57, y - h * 0.5, x + r, y - h)
    path(p, grass, range(0.18, 0.42), range(0.6, 1.53))
    if (random() < 0.24) oval(x + r, y - h, 1.3, range(2, 5), ink, 0.45)
  }
  repeat(3100, () => {
    const x = random() * W
    const y = field(x) + gaussian() * 19 + 44
    fleck(x, y, range(0.6, 2.4), random() > 0.31 ? mist : straw, random() * 0.43)
  })

  function puff(x: number, y: number, angle: number, size: number, color: string, a: number, count: number) {
    transform(x, y, angle, () => {
      line(0, 0, 0, size, color, a, 0.97)
      oval(0, size, 1.1, size * 0.18, straw, a)
      for (let k = 0; k < count; k++) {
        const theta = (k / (count - 1) - 0.5) * 2.6
        const d = size * (0.58 + 0.07 * sin(7 * k + size))
        line(0, 0, d * sin(theta), -d * cos(theta), color, a * 0.84, 0.8)
      }
    })
  }

  function flower(x: number, y: number, r: number, sway: number, n: number): Frame {
    const image = sprite(314, 407, (g) => {
      g.translate(157, 145)
      const length = H - y + 12
      const stem = new Path2D()
      stem.moveTo(0, 0)
      stem.bezierCurveTo(19 * sway, length * 0.48, -21 * sway, length * 0.7, -61 * sway, length)
      stem.lineTo(-70 * sway, length)
      stem.bezierCurveTo(-26 * sway, length * 0.7, 14 * sway, length * 0.48, -2 * sway, 0)
      path(stem, ink, 0.93)
      path(stem, heart, 0.68, 1)
      const shadow = new Path2D()
      shadow.moveTo(2 * sway, 0)
      shadow.bezierCurveTo(19 * sway, length * 0.48, -21 * sway, length * 0.7, -61 * sway, length)
      path(shadow, straw, 0.69, 1.18)
      tint(0, 0, r * 1.32, r * 1.32, mist, 0.18)
      tint(-0.24 * r, -0.2 * r, r * 1.15, r * 1.18, cream, 0.19)
      const rays = []
      for (let j = 0; j < n; j++) {
        const a = ((j + random()) / n) * tau
        const side = cos(a + 0.49)
        const gap = sway > 0 && side > 0.78 + 0.09 * sin(a * 13)
        const radius = r * range(0.89, 1.03)
        const d = radius * (gap ? range(0.57, 1.02) : 1)
        if (gap && random() < 0.62) continue
        const c = random() > 0.24 ? tip : straw
        const len = range(0.088, 0.194) * r
        const s = cos(a)
        const v = sin(a)
        const alpha = range(0.38, 0.76)
        const ray = new Path2D()
        ray.moveTo(s * r * 0.074, v * r * 0.074)
        ray.quadraticCurveTo(s * d * 0.5 + v * 4, v * d * 0.5 - s * 4, s * d, v * d)
        path(ray, c, alpha, 0.9)
        rays.push([s * d, v * d, a + Math.PI * 0.5, len, c, alpha] as const)
      }
      repeat(n, () => {
        const a = range(0, tau)
        if (sway > 0 && cos(a + 0.49) > 0.84 && random() > 0.31) return
        const l = r * sqrt(1 - random() ** 2) * 0.92
        const u = l * cos(a)
        const v = l * sin(a)
        line(0, 0, u, v, tip, 0.18, 0.8)
        if (l > r * 0.45) puff(u, v, a + Math.PI * 0.5, r * 0.12, tip, 0.37, 5)
      })
      for (const [u, v, a, l, c, alpha] of rays) {
        puff(u, v, a, l, c, alpha, 8)
        if (random() < 0.39) oval(u, v, 1.38, 1.38, pollen, 0.85)
      }
      oval(0, 0, r * 0.103, r * 0.103, heart)
      repeat(98, () => {
        const a = random() * tau
        const d = r * range(0.048, 0.16)
        const u = d * cos(a)
        const v = d * sin(a)
        line(u * 0.54, v * 0.54, u, v, random() < 0.56 ? heart : straw, 0.78, 1.4)
        if (random() < 0.26) oval(u, v, 1.35, 1.35, pollen)
      })
    })
    return (t) => {
      const angle = 0.022 * sin(t * 0.74 - x * 0.0037) + 0.009 * sin(1.33 * t + x * 0.007)
      transform(x, H, angle, () => stamp(image, -157, y - H - 145))
    }
  }

  const large = flower(205, 191, 104, 1, 161)
  const small = flower(991, 237, 71, -1, 121)
  const foreground = sprite(W, H, () => {
    fillBelow(
      wave((x) => 398 + 24 * sin(x / 116) - 57 * (x / 600 - 1) ** 4),
      deep,
      0.61,
    )
    for (let i = 0; i < 136; i++) {
      const x = range(-50, 1240)
      const y = range(380, 460)
      const h = range(45, 132) * (1 + 0.36 * cos(x * 0.016))
      const d = range(-7, 46)
      const c = random() < 0.77 ? ink : grass
      const reed = new Path2D()
      reed.moveTo(x - 2, y)
      reed.quadraticCurveTo(x + 0.19 * d, y - h * 0.68, x + d, y - h)
      reed.quadraticCurveTo(x + 0.24 * d + 4, y - h * 0.66, x + 2, y)
      path(reed, c, range(0.54, 0.83))
      if (i % 7 === 0) {
        transform(x + d, y - h, d * 0.013, () => {
          line(0, 3, 0, -20, c, 0.91, 1.3)
          for (let j = 0; j < 8; j++) {
            const sign = j % 2 ? 1 : -1
            line(0, -j * 2.5, sign * 3.4, -8 - j * 2.5, i % 3 ? ink : straw, 0.82, 1.95)
          }
        })
      }
    }
  })

  const floaters = Array.from({ length: 13 }, (_, i) => [
    (i + random()) / 13,
    range(-45, 76),
    range(11, 21),
    range(0, tau),
  ])
  const motes = Array.from({ length: 74 }, () => [range(8, 1192), range(155, 395), range(0.52, 2.19), range(0, tau)])
  return (t) => {
    large(t)
    small(t)
    stamp(foreground, 0, 0)
    for (const [phase, v, len, a] of floaters) {
      const f = (phase + t * (0.008 + 0.00052 * len)) % 1
      const x = 276 + 934 * f
      const y = 135 + (v + 34) * sin(3.5 * f) + 23 * sin(f * 6 + a) + 9 * sin(0.7 * t + a)
      const alpha = smoothstep(f * 12) * smoothstep(9 * (1 - f))
      puff(x, y, 0.88 + 0.56 * cos(t * 0.77 + a), len, tip, alpha * 0.9, 13)
    }
    for (const [u, v, r, a] of motes) {
      const x = u + 6 * cos(0.52 * t + a)
      const y = v + 7 * sin(0.41 * t + a)
      const alpha = (0.52 + 0.46 * cos(0.9 * t + a)) ** 2
      oval(x, y, r, r, pollen, alpha)
      if (r > 1.88) tint(x, y, r * 6, r * 6, pollen, 0.32 * alpha)
    }
  }
}
