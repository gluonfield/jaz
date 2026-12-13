import { type Landscape, W, H, tau, wave, repeat } from '@/components/home/scenery/drawing'

const { cos, sin, abs } = Math

export const afterglow: Landscape = (brush) => {
  const {
    random,
    range,
    gaussian,
    tone,
    box,
    oval,
    tint,
    fleck,
    star,
    stars,
    fadeBand,
    reflect,
    ripples,
    twinkles,
    transform,
    sprite,
    stamp,
  } = brush
  const horizon = 285
  const ink = tone('#0d0a28', '#e6e5ff')
  const violet = tone('#7f55ff', '#573ccf')
  const blue = tone('#639bff', '#2478cf')
  const coral = tone('#ff5278', '#ec395b')
  const fire = tone('#ff812e', '#fc631a')
  const gold = tone('#ffcb72', '#e97021')
  const light = tone('#fff6c6', '#ff9325')
  fadeBand(horizon, 266, violet, 0.32)
  tint(83, 198, 552, 172, blue, 0.38)
  tint(1082, 168, 468, 186, violet, 0.48)
  tint(600, horizon, 594, 192, coral, 0.82)
  stars(860)

  const y = horizon - 17
  tint(600, y, 237, 212, fire, 0.89)
  tint(600, y, 142, 148, gold, 1)
  oval(600, y, 82, 82, light)
  oval(600, y, 79, 79, ink)
  tint(600, y + 50, 149, 126, coral, 0.86)
  repeat(1120, () => {
    const angle = random() * tau
    const r = 82 + abs(gaussian()) * 9
    fleck(600 + r * sin(angle), y + r * cos(angle), range(0.48, 2), light, random())
  })

  function tide(x: number, z: number) {
    const u = x / W
    const edge = abs(2 * u - 1) ** 0.86
    const roll = 82 * cos(11 * u + 2 * sin(6 * u) + z * 2.1) + 54 * sin(17 * u - z * 1.4)
    return horizon - 11 - edge * (130 + roll) - 19 * sin(7 * u + z)
  }
  const ribbons = [0, 1, 2].map((k) => {
    const img = sprite(W, horizon, (ctx) => {
      const gradient = ctx.createLinearGradient(0, 0, W, 0)
      const colors = k === 1
        ? [coral, violet, gold, fire, coral, violet, blue]
        : [blue, violet, coral, gold, fire, coral, violet]
      const bands = colors.length - 1
      colors.forEach((c, i) => gradient.addColorStop(i / bands, c))
      ctx.strokeStyle = gradient
      repeat(89, (i) => {
        const f = i / 88
        const z = k + f * 0.74
        const curve = wave((x) => tide(x, z) + f * 32, 0, W, 4)
        ctx.globalAlpha = 0.039 + 0.38 * (1 - f) ** 24 + (i % 11 === 0 ? 0.21 : 0)
        ctx.lineWidth = i % 11 === 0 ? 0.97 : 2.1
        ctx.stroke(curve)
      })
      repeat(1840, () => {
        const x = range(0, W)
        const d = random() ** 3
        const y = tide(x, k) + gaussian() * (2 + 29 * d)
        const c = random() > 0.87 ? gold : colors[Math.round(x * bands / W)]
        fleck(x, y, range(0.54, 2.26), c, range(0.19, 0.96) * (1 - d))
      })
    })
    stamp(img, 0, 0, 0.55)
    return img
  })
  box(0, horizon, W, H - horizon, ink)
  fadeBand(horizon, -144, coral, 0.24)
  tint(600, horizon, 720, 66, fire, 0.96)
  tint(600, horizon, 394, 22, gold, 0.97)
  tint(600, horizon, 201, 10, light, 1)
  box(0, horizon - 1, W, 2, gold, 0.95)
  box(0, horizon - 0.5, W, 1, light)
  reflect(horizon, H - horizon, 0.86)
  repeat(1650, () => {
    const d = random() ** 1.4
    const x = random() * W
    const c = abs(x - 600) < range(23, 138) ? gold : random() < 0.5 ? coral : blue
    box(x, horizon + 2 + d * 135, range(1, 7 + d * 23), range(0.4, 1.7), c, range(0.06, 0.54) * (1 - d * 0.65))
  })
  const dust = Array.from({ length: 480 }, () => [random() * W, range(0, tau), range(0.65, 2.3)])
  return (t) => {
    twinkles(t, 114)
    ribbons.forEach((image, i) => {
      const scale = 1 + 0.067 * sin(t * 0.39 + i * 2)
      transform(0, horizon, 0, (ctx) => {
        ctx.scale(1, scale)
        stamp(image, 0, -horizon, 0.69)
        const x = (t * 39 + i * 433) % W
        const a = sin(tau * x / W) ** 2 * sin(t * 1.5 + i) ** 4
        star(x, tide(x, i) - horizon, 2 + 3 * a, light, a)
      })
    })
    for (const [x, f, s] of dust) {
      const z = (f / tau + t * (0.032 + 0.018 * s)) % 1
      fleck(x + 12 * sin(f + t * 0.35 + z), horizon - z * z * (94 + 25 * sin(x)), s, gold, sin(Math.PI * z) * 0.86)
    }
    const x = 598 + 32 * sin(t * 0.42)
    tint(x, horizon, 160, 12, light, 0.64)
    ripples(t, x, horizon + 2, 205, 130, gold, 280)
  }
}
