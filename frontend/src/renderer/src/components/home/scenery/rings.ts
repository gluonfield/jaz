import { type Landscape, W, tau, repeat } from '@/components/home/scenery/drawing'

const { abs, cos, sin } = Math

export const rings: Landscape = (brush) => {
  const {
    height,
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
  const gold = tone('#ffe7bf', '#b6794a')
  const lavender = tone('#a6afff', '#878bc8')
  const blue = tone('#629cfa', '#639cc6')
  const violet = tone('#a172ec', '#a783cd')
  const peach = tone('#ffac79', '#f6b67d')

  tint(94, height * 0.8, 590, 510, tone('#304caa', '#83b3ec'), 0.13)
  tint(1040, height * 0.62, 530, 430, violet, 0.084)
  tint(713, height, 770, 380, lavender, 0.1)
  const galaxy = (x: number) => height * (0.87 - 0.37 * x / W) + 29 * sin(x * 0.009) + 9 * cos(x * 0.042)
  transform(0, 0, 0, (ctx) => {
    for (let i = 0; i < 145; i++) {
      const x = range(-40, W + 40)
      const y = galaxy(x) + gaussian() * 37
      const r = range(40, 174)
      const nebula = ctx.createRadialGradient(x, y, 0, x, y, r)
      const color = random() > 0.68 ? violet : blue
      nebula.addColorStop(0, color)
      nebula.addColorStop(1, color + '00')
      ctx.globalAlpha = range(0.01, 0.063)
      ctx.fillStyle = nebula
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r)
    }
  })
  const dustLane = (x: number) => galaxy(x) + 17 * sin(x / 31) + 5 * cos(x / 6)
  repeat(490, () => {
    const x = random() * W
    const y = dustLane(x) + gaussian() * 29
    const size = range(8, 70)
    const c = cos(x / 73) + random() > 0.7 ? violet : blue
    transform(x, y, -0.41 + 0.25 * sin(x / 27), () => {
      oval(0, 0, size, size * 0.29, c, range(0.016, 0.057))
    })
  })
  stars(3450)
  repeat(21200, () => {
    const x = random() * W
    const spread = gaussian() * range(7, 92)
    const c = abs(spread) < 13 && random() < 0.32 ? gold : lavender
    fleck(x, dustLane(x) + spread, range(0.26, 1.64), c, range(0.07, 0.56))
  })

  const shadow = sprite(120, 60, () => tint(60, 30, 60, 30, tone('#070a19', '#fcfaff'), 0.32))
  repeat(170, () => {
    const x = random() * W
    const y = dustLane(x) + 14 * sin(x / 65) + gaussian() * 7
    transform(x, y, 0, (ctx) => {
      ctx.scale(range(0.26, 1), range(0.3, 1))
      stamp(shadow, -60, -30)
    })
  })
  for (const x of [148, 297, 405, 1110]) {
    const y = galaxy(x) + 55 * cos(x)
    tint(x, y, 43, 41, blue, 0.48)
    repeat(91, () => fleck(x + gaussian() * 12, y + gaussian() * 9, range(0.45, 1.5), lavender, random()))
    star(x, y, 4, tone('#ffefdc', '#ac795b'))
  }

  // Match the canvas object-position so cropping keeps the planet at the same point in the window.
  const cx = W * 0.74
  const cy = height * 0.82
  const radius = 51
  const tilt = -0.35
  const flattening = 0.206
  const bands = [
    [62, 70, lavender],
    [73, 87, peach],
    [89, 93, gold],
    [99, 119, lavender],
    [121, 124, gold],
    [132, 147, blue],
    [153, 154, lavender],
  ] as const

  transform(cx, cy, tilt, (ctx) => {
    function arcs(near: boolean) {
      for (const [inner, outer, color] of bands) {
        for (let r = inner; r <= outer; r += 0.55) {
          ctx.beginPath()
          ctx.ellipse(0, 0, r, r * flattening, 0, near ? 0 : Math.PI, near ? Math.PI : tau)
          ctx.strokeStyle = random() < 0.17 ? gold : color
          ctx.lineWidth = range(0.2, 0.94)
          ctx.globalAlpha = range(0.16, 0.75)
          ctx.stroke()
        }
      }
    }
    tint(-24, -28, 172, 120, peach, 0.19)
    arcs(false)
    const light = ctx.createRadialGradient(-37, -49, 4, -26, -30, 82)
    light.addColorStop(0, tone('#ffdeb1', '#fff2ce'))
    light.addColorStop(0.27, peach)
    light.addColorStop(0.51, tone('#87577b', '#b498af'))
    light.addColorStop(0.62, tone('#262952', '#8796bd'))
    light.addColorStop(1, tone('#0c1027', '#5d6c96'))
    ctx.fillStyle = light
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.arc(0, 0, radius, 0, tau)
    ctx.fill()
    ctx.save()
    ctx.clip()
    for (let y = -radius; y < radius; y += 0.85) {
      ctx.beginPath()
      ctx.moveTo(-radius, y)
      ctx.quadraticCurveTo(0, y + 12, radius, y)
      ctx.strokeStyle = sin(y * 0.33) > 0.2 ? gold : lavender
      ctx.globalAlpha = range(0.02, 0.21)
      ctx.lineWidth = range(0.25, 1.45)
      ctx.stroke()
    }
    oval(-22, 17, 8, 2.2, peach, 0.39)
    oval(-23, 17, 4.8, 1, violet, 0.37)
    path('M-48 -7Q-36 -12 9 -6T49 -7 M-49 -15Q-8 -10 9 -14T49 -15', gold, 0.47, 1.1)
    repeat(1500, () => fleck(gaussian() * 34, gaussian() * 34, range(0.36, 1.25), gold, range(0.02, 0.24)))
    ctx.restore()
    ctx.beginPath()
    ctx.arc(0, 0, radius, 3.06, 5.29)
    ctx.strokeStyle = tone('#ffecd2', '#fff1cc')
    ctx.lineWidth = 1.3
    ctx.stroke()
    arcs(true)
  })

  transform(cx + 168, cy - 27, tilt, (ctx) => {
    const light = ctx.createRadialGradient(-5, -4, 0.6, 0, 0, 8)
    light.addColorStop(0, '#ffecbb')
    light.addColorStop(0.52, tone('#9a8ec8', '#837eb3'))
    light.addColorStop(1, tone('#121934', '#534f83'))
    ctx.fillStyle = light
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.arc(0, 0, 8, 0, tau)
    ctx.fill()
  })

  const dust = Array.from({ length: 340 }, () => {
    const [inner, outer, color] = bands[Math.floor(random() * bands.length)]
    return [range(inner, outer), random() * tau, range(0.35, 1.65), color] as const
  })
  return (t) => {
    twinkles(t, height)
    shootingStar(t + 1, 16, 364, height * 0.76, -0.27, tone('#9af8ff', '#ac6161'))
    shootingStar(t + 9, 21, 1110, height * 0.7, -0.27, tone('#ceb3ff', '#6a82be'))
    transform(cx, cy, tilt, () => {
      for (const [r, theta, s, c] of dust) {
        const phase = theta - t * 0.053 * (80 / r) ** 1.5
        const x = cos(phase) * r
        const y = sin(phase) * r * flattening
        if (y < 0 && x * x + y * y < radius * radius) continue
        const a = 0.45 + 0.39 * sin(theta * 23 + t * 0.94)
        if (s > 1.625) star(x, y, s, c, a)
        else fleck(x, y, s, c, a)
      }
    })
  }
}
