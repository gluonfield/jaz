import { type Landscape, W, tau, clamp01, repeat } from '@/components/home/scenery/drawing'

const { cos, sin, sqrt } = Math

export const rings: Landscape = (brush) => {
  const {
    transform,
    random,
    range,
    gaussian,
    tone,
    oval,
    path,
    tint,
    fleck,
    star,
    stars,
    sprite,
    stamp,
    twinkles,
    shootingStar,
  } = brush
  const chalk = tone('#fff4cb', '#ab613a')
  const lav = tone('#9fa9ff', '#575bad')
  const aqua = tone('#67c9ed', '#29628b')
  const cx = 818
  const cy = 278
  const radius = 229
  tint(752, 267, 815, 247, lav, 0.24)
  stars(1600)
  repeat(11800, () => {
    const x = random() * W
    const y = gaussian() * 28 + 346 - x * 0.24 + 40 * sin(x * 0.006)
    fleck(x, y, range(0.25, 2), random() > 0.6 ? lav : aqua, range(0.08, 0.61))
  })

  const tilt = -0.223
  const peach = tone('#ffa16d', '#e38751')
  const colors = [peach, chalk, tone('#ad8e99', '#927585'), tone('#97beff', '#6c82b1')]
  function discs(near: boolean) {
    const bands = [
      [287, 318, 0.49, 3],
      [323, 331, 0.84, 1],
      [333, 407, 0.93, 0],
      [414, 432, 0.9, 1],
      [449, 563, 0.8, 2],
      [564, 584, 0.92, 1],
      [598, 602, 0.91, 0],
      [625, 724, 0.57, 3],
      [737, 740, 0.79, 1],
      [809, 810, 0.91, 1],
      [857, 858, 0.72, 3],
    ]
    transform(cx, cy, tilt, (ctx) => {
      for (const [low, high, a, k] of bands) {
        for (let r = low; r <= high; r += 0.97) {
          ctx.beginPath()
          ctx.ellipse(0, 0, r, r * 0.196, 0, near ? 0 : Math.PI, near ? Math.PI : tau)
          ctx.strokeStyle = colors[random() < 0.76 ? k : Math.floor(random() * 4)]
          ctx.lineWidth = range(0.28, 1.35)
          ctx.globalAlpha = a * range(0.3, 1)
          ctx.stroke()
        }
        repeat(770 + (high - low) * 60, () => {
          const r = range(low, high)
          const theta = Math.PI * random() * (near ? 1 : -1)
          const x = cos(theta) * r
          const y = sin(theta) * r * 0.196
          const bright = random() ** 6
          fleck(
            x,
            y + gaussian() * range(0.44, 3.5),
            range(0.5, 2.4) + bright,
            bright > 0.5 ? chalk : colors[k],
            a * range(0.3, 1),
          )
        })
      }
    })
  }
  discs(false)
  function globe(x: number, y: number, r: number, moon: boolean) {
    transform(x, y, tilt, (ctx) => {
      tint(-r * 0.42, -r * 0.28, r * 1.55, r * 1.4, peach, 0.34)
      const base = tone('#121832', '#788ab6')
      oval(0, 0, r, r, base)
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, tau)
      ctx.clip()
      const rim = tone('#ffc58e', '#fff4cc')
      const haze = tone('#58589a', '#c7b7c1')
      const sunlit = tone('#e58b6a', '#facb97')
      oval(0, 0, r, r, haze, 0.26)
      for (let i = 0; i < 105; i++) {
        const f = i / 104
        oval(-r * f * 0.82, -r * f * 0.78, r * (1 - 0.66 * f), r * (1 - 0.66 * f), f > 0.5 ? sunlit : peach, 0.029)
      }
      oval(r * 0.36, r * 0.41, r * 0.995, r * 0.995, base, 0.84)
      repeat(120, (i) => {
        const t = i / 120
        oval(r * (0.139 + 0.58 * t), r * (0.216 + 0.42 * t), r, r, base, 0.026)
      })
      if (!moon) {
        for (let i = -r; i < r; i += 0.88) {
          const h = 1 - (i / r) ** 2
          const d = sqrt(h) * r
          const m = 10 * sin(i * 0.063) + 3 * cos(i * 0.15) + 2 * sin(i * 0.51)
          const c = m > 3 ? peach : m < -7 ? lav : rim
          path(`M${-d} ${i}q${d} ${d * 0.33} ${d * 2} 0`, c, range(0.06, 0.31), range(0.35, 1.6))
        }
        repeat(34000, () => {
          const h = 2 * random() - 1
          const u = random() * 2 - 1
          const d = u * u + h * h
          if (d > 1) return
          const lit = clamp01(-0.64 * u - 0.72 * h - 0.63 * sqrt(1 - d))
          const l = random()
          fleck(u * r, h * r, range(0.45, 2.1), l < lit ? rim : l > 0.6 ? lav : base, range(0.13, 0.56))
        })
      }
      repeat(24, (i) => {
        const p = i / 24
        ctx.beginPath()
        ctx.arc(0, 0, r * (1 - 0.1 * p * p), 2.86 + 0.85 * p, 5.94 - 0.75 * p)
        ctx.strokeStyle = i < 7 ? rim : peach
        ctx.lineWidth = moon ? 0.55 : 2
        ctx.globalAlpha = 0.88 * (1 - p) ** 2
        ctx.stroke()
      })
    })
  }
  globe(cx, cy, radius, false)
  discs(true)
  const moon = sprite(184, 184, () => globe(92, 92, 40, true))
  const small = sprite(64, 64, () => globe(32, 32, 13, true))
  const dust = Array.from({ length: 600 }, (_, i) => {
    const r = i % 3 === 0 ? range(335, 408) : i % 3 === 1 ? range(565, 588) : range(630, 735)
    return [r, random() * tau, range(0.9, 2.62), random() > 0.43 ? chalk : colors[3]] as const
  })
  return (t) => {
    twinkles(t, 83)
    shootingStar(t + 1, 16, 325, 135, -0.27, tone('#9af8ff', '#ac6161'))
    shootingStar(t + 9, 21, 574, 61, -0.27, tone('#ceb3ff', '#6a82be'))
    transform(cx, cy, tilt, () => {
      for (const [r, theta, s, c] of dust) {
        const phase = theta - t * 0.053 * (350 / r) ** 1.5
        const x = cos(phase) * r
        const y = sin(phase) * r * 0.196
        if (y < 0 && x * x + y * y < radius * radius) continue
        const a = 0.45 + 0.39 * sin(theta * 23 + t * 0.94)
        if (s > 2.555) star(x, y, s, c, a)
        else fleck(x, y, s, c, a)
      }
    })
    stamp(moon, 233 + 21 * sin(0.062 * t), 70 - 7 * sin(0.062 * t))
    stamp(small, 166 - 22 * sin(0.091 * t), 269 + 10 * sin(0.091 * t))
  }
}
