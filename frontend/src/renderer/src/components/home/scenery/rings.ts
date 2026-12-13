import { type Landscape, W, tau, repeat } from '@/components/home/scenery/drawing'

const { cos, sin } = Math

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

  tint(191, 998, 666, 439, tone('#304caa', '#83b3ec'), 0.41)
  tint(969, 824, 517, 379, violet, 0.25)
  tint(713, height, 768, 379, lavender, 0.15)
  const coral = tone('#ff639e', '#cc527a')
  const core = tone('#fff9de', '#fff1d2')
  const sky = tone('#060920', '#ffffff')
  const cloud = (color: string) => sprite(96, 96, () => tint(48, 48, 48, 48, color, 1))
  const clouds = [coral, violet, blue, lavender].map(cloud)
  const shadow = cloud(sky)
  const center = 321
  const level = 981
  transform(center, level, -0.42, (ctx) => {
    ctx.scale(1, 0.33)
    tint(0, 0, 528, 512, violet, 0.55)
    tint(0, 0, 297, 316, coral, 0.69)
    function spiral(r: number, i: number) {
      const arm = i % 2
      return arm * Math.PI + 4.2 * Math.log1p(r / 133) + 0.042 * sin(r / 18 + arm)
    }
    repeat(1950, (i) => {
      const r = range(22, 458)
      const theta = spiral(r, i)
      const d = r + gaussian() * (10 + 0.12 * r)
      const size = range(0.14, 1.45)
      const color = r + gaussian() * 67 < 194 ? i % 2 : 1 + i % 3
      transform(cos(theta) * d, sin(theta) * d, theta, (ctx) => {
        ctx.scale(size * 0.82, size * 1.94)
        stamp(clouds[color], -48, -48, range(0.08, 0.26) * (1 - r / 520))
      })
    })
    repeat(540, (i) => {
      const r = range(60, 455)
      const theta = spiral(r, i) + 0.91 + gaussian() * 0.19
      const d = r + gaussian() * 6 + 6 * sin(r * 0.18)
      transform(cos(theta) * d, sin(theta) * d, theta, (ctx) => {
        ctx.scale(range(0.16, 0.68), range(0.22, 1.28))
        stamp(shadow, -48, -48, 0.35 * (1 - r / 540))
      })
    })
    repeat(226, (i) => {
      const r = range(75, 427)
      const theta = spiral(r, i) + gaussian() * 0.36
      const x = cos(theta) * r
      const y = sin(theta) * r
      const c = i % 3 ? blue : coral
      tint(x, y, 31, 46, c, 0.51)
      repeat(42, () => fleck(x + gaussian() * 9, y + gaussian() * 19, range(0.4, 2.4), i % 4 ? c : gold, random()))
    })
    repeat(14100, (i) => {
      const r = range(32, 471)
      const theta = spiral(r, i) + gaussian() * range(0.01, 0.75)
      const d = r + gaussian() * 13
      const x = cos(theta) * d
      const y = sin(theta) * d + gaussian() * 18
      const color = i % 7 ? (r < 169 ? gold : lavender) : core
      const size = range(0.38, 1.73)
      fleck(x, y, size * 1.28, color, random() * (1 - r / 596))
    })
    tint(0, 0, 164, 156, peach, 0.98)
    tint(0, 0, 101, 117, gold, 0.98)
  })
  tint(center, level, 91, 79, peach, 0.86)
  tint(center, level, 55, 36, core, 1)
  tint(center, level, 184, 3, core, 0.79)
  stars(3450)
  for (const [x, y, r] of [[103, 911, 5], [149, 1097, 9], [568, 959, 6], [632, 819, 4], [1090, 836, 7]]) {
    tint(x, y, r * 7, r * 7, blue, 0.42)
    tint(x, y, r * 3, r * 3, tone('#ccd7ff', '#ffffff'), 0.92)
    star(x, y, r * 0.69, tone('#fff9e1', '#5367b4'))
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

  tint(cx - 70, cy - 8, 243, 154, violet, 0.36)
  tint(cx - 44, cy - 31, 87, 87, peach, 0.66)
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
    tint(-27, -43, 46, 33, peach, 0.78)
    tint(-27, -43, 19, 15, core, 0.95)
    star(-27, -43, 5, core)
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
