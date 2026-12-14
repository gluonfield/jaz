import { type Landscape, W, H, repeat, tau } from '@/components/home/scenery/drawing'

const { atan2, cos, sin, sqrt } = Math
const pads = [
  [13, 227, 44], [89, 349, 49], [152, 361, 34], [28, 319, 56], [32, 410, 84], [281, 416, 47],
  [420, 410, 40], [499, 402, 26], [719, 391, 30], [750, 420, 46], [1145, 162, 32], [1204, 205, 59],
  [1112, 194, 39], [1150, 245, 54], [1186, 326, 31], [1076, 389, 46], [1165, 428, 83],
]
const ripples = [[406, 256, 7], [860, 144, 5], [242, 324, 1], [1026, 281, 9], [555, 325, 3], [93, 154, 2]]
const markings = [
  [16, 0, 15, 15], [22, 3, 8, 11], [39, 13, 19, 12, 1], [42, 2, 16, 9], [38, -6, 10, 9],
  [33, 19, 13, 8], [56, -12, 13, 16, 1], [65, -6, 12, 8], [68, 1, 7, 6], [79, 1, 11, 5],
]

export const koi: Landscape = (brush) => {
  const { path, oval, tint, transform, line, range, random, fadeBand, sprite, stamp, tone } = brush
  const ink = '#021a22'
  const ivory = '#fff4db'
  const red = '#f0361e'
  const orange = '#f8801e'
  const gold = tone('#ffc54d', '#ffad27')
  const water = tone('#59f4ce', '#22a496')
  const foam = tone('#adeade', '#ffffff')
  const shadow = tone(ink, '#2e898c')
  fadeBand(H, 411, tone('#013440', '#86d4c5'), 1)
  tint(300, 298, 472, 233, tone('#028587', '#34b8b1'), 0.5)
  tint(898, 300, 392, 233, tone('#19547d', '#72bed5'), 0.65)
  tint(630, 379, 420, 168, tone(ink, '#58beba'), 0.86)
  repeat(2200, () => {
    const x = W * random()
    const y = range(54, 416)
    const r = range(0.45, 1.82)
    oval(x, y, r, r, random() > 0.48 ? water : gold, y / 416 * random() * 0.38)
  })

  const sparkle = new Path2D('M0 -1L.087 -.17 .85 0 .087 .125 0 1 -.087 .125 -.85 0 -.087 -.17Z')
  function glint(x: number, y: number, radius: number, color: string, opacity = 1, angle = 0) {
    transform(x, y, angle, (ctx) => {
      ctx.scale(radius, radius)
      path(sparkle, color, opacity)
    })
  }
  function lotus(x: number, y: number, size: number) {
    tint(x, y, size * 2.6, size * 2.3, '#ff705b', 0.36)
    transform(x, y, 0, (ctx) => {
      ctx.scale(size / 31, size / 31)
      const colors = ['#dd4a84', '#fc8ca8', '#ffdfce']
      colors.forEach((color, row) => {
        repeat(11, (i) => {
          transform(0, 0, tau * (i + 0.47 * row) / 11, (petal) => {
            petal.scale(1 - row * 0.23, 1 - row * 0.23)
            path('M0 0Q-14 -12 0 -33Q15 -13 0 0', color)
            path('M0 -1Q-6 -19 0 -33Q1 -16 0 -1', ivory, 0.91)
            path('M0 -32Q15 -13 0 0', ivory, 0.83, 1)
          })
        })
      })
      oval(0, 0, 7, 7, gold)
      glint(0, 0, 9, ivory)
    })
  }
  const lilies = sprite(W, H, () => {
    const leaf = new Path2D()
    leaf.moveTo(0.13, 0.02)
    leaf.arc(0, 0, 1, 0.32, tau - 0.14)
    leaf.closePath()
    for (const [x, y, r] of pads) {
      tint(x, y, r * 1.68, r * 1.5, shadow, 0.85)
      transform(x, y, range(-3, 3), (ctx) => {
        ctx.scale(r, r)
        path(leaf, random() > 0.48 ? tone('#065250', '#338779') : tone('#096862', '#529e78'))
        ctx.save()
        ctx.clip(leaf)
        tint(0.4, -0.25, 1.22, 1.04, '#8dce6c', 0.61)
        tint(-0.3, 0.3, 0.9, 1, shadow, 0.67)
        for (let a = 0.32; a < 6.16; a += 0.33) line(0.13, 0.02, cos(a), sin(a), water, 0.35, 0.017)
        ctx.restore()
        path(leaf, '#81e7a3', 0.6, 0.028)
        oval(0.33, 0.44, 0.07, 0.07, shadow)
        oval(0.33, 0.43, 0.05, 0.06, foam)
      })
    }
    lotus(74, 324, 38)
    lotus(174, 382, 18)
    lotus(1133, 192, 31)
    lotus(1180, 260, 14)
    lotus(724, 395, 15)
  })

  const fish = [
    { cx: 248, cy: 239, rx: 147, ry: 83, phase: 2.5, speed: 0.158, scale: 1.19, body: ivory, spots: [red, red], mirror: 1 },
    { cx: 929, cy: 235, rx: 144, ry: 84, phase: 0.96, speed: -0.154, scale: 1.05, body: gold, spots: [orange, orange], mirror: 1 },
    { cx: 604, cy: 281, rx: 134, ry: 64, phase: 2.96, speed: -0.187, scale: 0.66, body: ivory, spots: [red, ink], mirror: -1 },
  ]
  const tail = new Path2D('M-3 -6C18 -8 21 -24 61 -28C46 -12 37 -4 26 0C38 5 45 13 50 26Q26 25 10 10L-3 6Z')
  const fin = new Path2D('M0 0C8 18 29 31 52 26Q58 15 24 -8L0 -12Z')
  const whisker = new Path2D('M0 0Q-6 14 0 20')
  const spine = Array.from({ length: 91 }, (_, i) => {
    const width = i < 26 ? sqrt(1 - ((26 - i) / 26) ** 2) * 27 : 16 + 11 * cos(Math.PI * (i - 26) / 64)
    return { width, amplitude: (i / 90) ** 2 * 15 + 2.4, x: 0, y: 0, angle: 0, nx: 0, ny: 0 }
  })
  function swim(t: number, { cx, cy, rx, ry, phase, speed, scale, body, spots, mirror }: (typeof fish)[number]) {
    const beat = t * 2.13 + phase
    const bend = scale / ((rx + ry) * 0.59) * Math.sign(speed)
    const back = new Path2D()
    spine.forEach((p, i) => {
      const a = phase + t * speed - i * 2 * bend
      const swing = sin(beat - 0.062 * i) * p.amplitude * scale
      p.x = cx + (rx + swing) * cos(a)
      p.y = cy + (ry + swing) * sin(a)
      p.angle = atan2(-ry * cos(a) * bend, rx * sin(a) * bend)
      p.nx = -scale * sin(p.angle)
      p.ny = scale * cos(p.angle)
      back.lineTo(p.x + p.nx * p.width, p.y + p.ny * p.width)
    })
    for (let i = spine.length - 1; i >= 0; i--) {
      const p = spine[i]
      back.lineTo(p.x - p.nx * p.width, p.y - p.ny * p.width)
    }
    back.closePath()
    transform(3, 11, 0, () => path(back, shadow, 0.52))

    function at(i: number, offset: number, turn: number, side: number, paint: (ctx: CanvasRenderingContext2D) => void) {
      const p = spine[i]
      transform(p.x + p.nx * offset, p.y + p.ny * offset, p.angle + turn, (ctx) => {
        ctx.scale(scale, scale * side)
        paint(ctx)
      })
    }
    at(90, 0, 0.5 * sin(beat - 5.6), 1, () => {
      path(tail, body, 0.82)
      for (const d of [1, -1]) repeat(6, (i) => line(0, d * 3, 38 + i, d * (4 + i * 3), ivory, 0.74))
    })
    for (const d of [1, -1]) {
      at(27, d * 19, d * (0.17 + 0.14 * cos(beat)), d, () => {
        path(fin, body, 0.78)
        repeat(6, (i) => line(0, 0, 25 + i * 5, 18 + i, ivory, 0.7, 1.2))
      })
      at(60, d * 6, 0.12 * d, d, (ctx) => {
        ctx.scale(0.54, 0.54)
        path(fin, body, 0.72)
      })
    }

    path(back, body)
    transform(0, 0, 0, (ctx) => {
      ctx.clip(back)
      for (const [i, side, w, h, color = 0] of markings) {
        at(i, mirror * side, 0.17, 1, () => oval(0, 0, w, h, spots[color]))
      }
      for (let i = 5; i < 87; i++) {
        const p = spine[i]
        const d = p.width * 0.86
        oval(p.x - p.nx * d, p.y - p.ny * d, scale * 6, scale * 6, '#12717b', 0.08)
      }
      for (let i = 25; i < 74; i += 4) {
        const p = spine[i]
        for (let d = -20; d <= 20; d += 7) {
          oval(p.x + p.nx * d, p.y + p.ny * d, 1.2 * scale, 1.2 * scale, ivory, 0.68)
        }
      }
      at(51, 0, 0, 1, () => tint(0, 0, 56, 9, ivory, 0.77))
    })
    path(back, ivory, 0.61, 1.1 * scale)
    for (const d of [1, -1]) {
      at(11, d * 18, 0, d, () => {
        oval(0, 0, 5, 3.5, '#c5a061')
        oval(0, 0, 4.25, 3.4, ink)
        oval(-1, -1, 1.4, 1, ivory)
      })
      at(1, d * 6, 0, d, () => path(whisker, ivory, 0.78, 1))
    }
  }

  const petal = new Path2D('M-6 0Q1 -5 7 0Q-1 6 -6 0')
  const glow = sprite(36, 36, () => tint(18, 18, 18, 18, gold, 0.21))
  return (t) => {
    for (const f of fish) swim(t, f)
    stamp(lilies, 0, 0)
    for (const [x, y, delay] of ripples) {
      const p = (t * 0.14 + delay * 0.117) % 1
      const rings = new Path2D()
      for (const start of [0, 0.12, 0.22]) {
        if (p <= start) continue
        const r = 125 * (p - start)
        rings.moveTo(x + r, y)
        rings.ellipse(x, y, r, r * 0.81, 0, 0, tau)
      }
      path(rings, foam, (1 - p) ** 2 * 0.65, 1.3)
    }
    repeat(90, (i) => {
      const x = (W + i * 215.39 + 13 * sin(t * 0.2 + i)) % W
      const y = 153 + 225 * (0.5 + 0.5 * sin(78 * i + t * 0.041))
      if (i % 4) {
        const a = 0.5 + 0.5 * cos(i * 6.31 + t * 0.59)
        glint(x, y, 3 + 5 * a, gold, a ** 3, 0.61)
        stamp(glow, x - 18, y - 18, a ** 3)
      } else {
        transform(x, y, t * 0.14 + i, () => path(petal, i % 3 ? '#ff99b4' : ivory, 0.8))
      }
    })
  }
}
