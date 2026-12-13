import { type Landscape, W, H, tau, smoothstep, wave, repeat } from '@/components/home/scenery/drawing'

const { cos, sin, abs, min, max } = Math

export const afterglow: Landscape = (brush) => {
  const {
    random,
    range,
    gaussian,
    tone,
    box,
    path,
    tint,
    fleck,
    star,
    stars,
    fadeBand,
    reflect,
    ripples,
    twinkles,
    night,
  } = brush
  function horizon(y: number, x = 600) {
    const light = tone('#fff3c9', '#c64b24')
    const fire = tone('#ff7f33', '#fc8745')
    const warm = tone('#ffb063', '#db6928')
    tint(x, y, 680, 46, fire, 0.78)
    tint(x, y, 320, 14, fire, 0.86)
    tint(x, y, 130, 6, light, 1)
    repeat(2400, () => {
      const u = random() * W
      const d = random() ** 3
      const h = gaussian() * (3 + 65 * d)
      const a = range(0.3, 1) * (1 - 0.78 * d)
      fleck(u, y - abs(h), range(0.4, 2.2), random() > 0.6 ? light : fire, a)
    })
    box(0, y - 1, W, 1.8, warm, 0.78)
    box(0, y - 0.6, W, 1, light)
    repeat(22, () => box(random() * W, y - random(), range(5, 100), range(0.4, 1.9), light, range(0.3, 1)))
    repeat(1300, () => {
      const d = random() ** 2
      const u = x + gaussian() * (42 + 140 * d)
      const h = y + d * (H - y)
      const a = (0.24 + 0.7 * random()) * (1 - 0.9 * d)
      box(u, h, range(0.4, 4 + 17 * d), range(0.35, 1.8), random() > 0.6 ? light : warm, a)
    })
  }

  const y = 286
  const palette = night
    ? ['#ff7c38', '#ff9061', '#ff8894', '#a68aff', '#777aff', '#637aff']
    : ['#df551c', '#f3753b', '#dd6383', '#8655cc', '#5250cc', '#315ccd']
  fadeBand(y, 257, palette[4], 0.13)
  fadeBand(y, -120, palette[2], 0.08)
  tint(108, y - 105, 600, 192, palette[5], 0.28)
  tint(1040, y - 90, 620, 214, palette[4], 0.26)
  tint(600, y, 730, 126, palette[0], 0.5)
  stars(1250)
  function tide(u: number, z: number) {
    const x = u / W
    const edge = 0.14 + 0.96 * abs(2 * x - 1) ** 0.83
    const a = sin(9 * x + z * 2.97 + 0.76 * sin(6 * x + z))
    const b = cos(17 * x - 3 * z + 1.7 * sin(6 * x - z + 0.32))
    const c = sin(4.5 * x + z * 3.35 + 0.66 * sin(10 * x + z * 2))
    return edge * (116 + 44 * a + 35 * b + 59 * c)
  }
  function color(h: number) {
    return palette[min(5, max(0, Math.floor(h / 31)))]
  }
  repeat(42, (i) => {
    const z = i / 16
    const strand = new Path2D()
    for (let x = 0; x < W; x += 8) {
      const crest = tide(x, z)
      strand.lineTo(x, y - max(0, crest))
      const spread = 4 + 11 * sin(x / 90 + z * 5) ** 2
      for (let j = 0; j < 2; j++) {
        const h = crest + gaussian() * spread + random() * 9
        if (h < 0 || h > y) continue
        const shine = random() ** 10
        const c = random() > 0.93 ? tone('#fff0c9', '#442581') : color(h + range(-24, 24))
        const s = (range(0.83, 2.35) + 1.3 * shine) * (0.8 + z * 0.155)
        fleck(x + random() * 8, y - h, s, c, (range(0.16, 0.69) + shine * 0.7) * smoothstep(1.35 - h / y))
      }
    }
    strand.lineTo(W, y - max(0, tide(W, z)))
    path(strand, color(tide(100, z)), i % 8 ? 0.15 : 0.34, 1.25)
  })
  repeat(14, () => {
    const z = range(0, 2.45)
    const x = random() * W
    const len = range(90, 370)
    const f = (u: number) => y - abs(tide(u, z))
    const c = color(y - f(x))
    for (let u = x; u < min(W, x + len); u += 1.5) {
      const h = sin(Math.PI * (u - x) / len) * (28 + 16 * sin(u / 27))
      box(u, f(u), 1.6, -h * range(0.55, 1.18), c, range(0.035, 0.14))
    }
    path(wave(f, x, x + len), c, 0.53, 0.82)
  })
  horizon(y)
  reflect(y, H - y, 0.57)
  repeat(920, () => {
    const u = range(0, W)
    const depth = random() ** 1.3
    const c = color(depth * 169 + 29 * sin(u / 64))
    const alpha = range(0.07, 0.56) * (1 - depth * 0.63)
    box(u, y + 1 + depth * (H - y - 1), range(1, 6 + depth * 21), range(0.5, 1.3), c, alpha)
  })
  const dust = Array.from({ length: 2700 }, () => [
    random() * W,
    range(-1.6, 1.6),
    gaussian() * 4,
    range(0.65, 2.3),
    range(0, tau),
  ])
  const warm = tone('#ffde9d', '#ca5c29')
  const bright = tone('#ffe0bf', '#a14136')
  return (t) => {
    twinkles(t, 114)
    for (let k = 0; k < 3; k++) {
      const offset = t * 0.36 + k * 0.71
      const crest = (u: number) =>
        y -
        ((0.18 + 0.81 * abs(u / 600 - 1) ** 0.73) *
          (135 + 42 * cos(u / 76 - offset) + 28 * sin(u / 43 + k * 0.7 + t * 0.27) + 23 * cos(u / 110 + 1 + t * 0.38)) -
          k * 8)
      path(
        wave((u) => min(y, crest(u)), 0, W, 4),
        palette[5 - k],
        0.54,
        1.23,
      )
      const u = (t * 39 + k * 433) % W
      const a = abs(sin(tau * u / W)) * sin(t * 1.5 + k) ** 4
      star(u, crest(u), 2 + 2 * a, bright, a)
      let before = crest(0)
      for (let x = 0; x < W; x += 8) {
        const after = crest(x + 8)
        for (let j = 0; j < 6; j++) {
          const i = (x * 3 + 97 * k + j) % dust.length
          const [u, w, v, s, f] = dust[i]
          const vx = u % 8
          const height = before + ((after - before) * vx) / 8 + v + 3 * w * sin(t * 0.63 + f)
          if (height < y) fleck(x + vx, height, s, j === 0 ? bright : palette[5 - k], 0.52 + 0.4 * sin(f + t))
        }
        before = after
      }
    }
    for (let i = 0; i < 430; i++) {
      const [x, v, u, s, f] = dust[i]
      const z = (f / tau + t * (0.032 + 0.018 * s)) % 1
      fleck(x + 12 * sin(v + t * 0.35 + z), y - z * z * (81 + u * 4), s * 1.12, warm, sin(Math.PI * z) * 0.86)
    }
    const x = 594 + 85 * sin(t * 0.42)
    tint(x, y, 160, 12, bright, 0.61)
    ripples(t, x, 287, 205, 130, warm, 300)
  }
}
