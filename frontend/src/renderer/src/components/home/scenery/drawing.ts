export const W = 1200
export const H = 420
export const tau = 2 * Math.PI
const { cos, sin, abs, min, max, sqrt } = Math
export const clamp01 = (x: number) => max(0, min(1, x))

export function smoothstep(value: number) {
  const x = clamp01(value)
  return x * x * (3 - 2 * x)
}

export function repeat(count: number, draw: (i: number) => void) {
  for (let i = 0; i < count; i++) draw(i)
}

function surface(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

export function wave(f: (x: number) => number, x0 = 0, x1 = W, step = 2) {
  const p = new Path2D()
  for (let x = x0; x <= x1; x += step) p.lineTo(x, f(x))
  return p
}

function drawing(g: CanvasRenderingContext2D, night: boolean, scale: number, seed: number) {
  const height = g.canvas.height / scale
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const range = (a: number, b: number) => a + (b - a) * random()
  const gaussian = () => sqrt(-2 * Math.log(1 - random())) * sin(tau * random())

  const tone = (dark: string, light: string) => (night ? dark : light)
  function pen(c: string, a: number) {
    g.fillStyle = c
    g.globalAlpha = clamp01(a)
  }
  function box(x: number, y: number, w: number, h: number, c: string, a = 1) {
    pen(c, a)
    g.fillRect(x, y, w, h)
  }
  function oval(x: number, y: number, w: number, h: number, c: string, a = 1) {
    pen(c, a)
    g.beginPath()
    g.ellipse(x, y, w, h, 0, 0, tau)
    g.fill()
  }
  function path(d: string | Path2D, c: string, a = 1, t = 0) {
    const p = typeof d === 'string' ? new Path2D(d) : d
    pen(c, a)
    if (!t) g.fill(p)
    else {
      g.strokeStyle = c
      g.lineWidth = t
      g.stroke(p)
    }
  }
  function line(x: number, y: number, u: number, v: number, c: string, a = 1, t = 1) {
    g.beginPath()
    g.moveTo(x, y)
    g.lineTo(u, v)
    g.lineWidth = t
    g.globalAlpha = clamp01(a)
    g.strokeStyle = c
    g.stroke()
  }
  function tint(x: number, y: number, w: number, h: number, c: string, a: number) {
    transform(x, y, 0, (ctx) => {
      ctx.scale(w, h)
      const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
      light.addColorStop(0, c)
      light.addColorStop(0.22, c + 'a0')
      light.addColorStop(0.58, c + '30')
      light.addColorStop(1, c + '00')
      ctx.fillStyle = light
      ctx.globalAlpha = clamp01(a)
      ctx.fillRect(-1, -1, 2, 2)
    })
  }
  function fleck(x: number, y: number, s: number, c: string, a = 1) {
    box(x - s * 0.5, y - s * 0.5, s, s, c, a)
  }
  function star(x: number, y: number, r: number, c: string, a = 1) {
    fleck(x, y, r * 0.76, c, a)
    line(x - r * 1.48, y, x + r * 1.48, y, c, a * 0.74, 0.74)
    line(x, y - r * 2, x, y + r * 2, c, a * 0.9, 0.83)
  }
  let sparkle: Path2D
  function glint(x: number, y: number, radius: number, color: string, opacity = 1, angle = 0) {
    transform(x, y, angle, (ctx) => {
      ctx.scale(radius, radius)
      sparkle ??= new Path2D('M0 -1L.087 -.17 .85 0 .087 .125 0 1 -.087 .125 -.85 0 -.087 -.17Z')
      path(sparkle, color, opacity)
    })
  }
  function stars(n = 920) {
    repeat(n, () => {
      const x = random() * W
      const y = random() * height
      const r = random() ** 9
      const c = random() < 0.5 ? tone('#abc9ff', '#7889b5') : tone('#ffe8d2', '#d49a78')
      const a = range(0.18, 0.83) * smoothstep(y / 90) * (night ? 1 : 0.52)
      if (r > 0.93) star(x, y, range(1.4, 3.2), c, a)
      else fleck(x, y, 0.75 + 1.55 * r, c, a)
    })
  }
  function fadeBand(y: number, delta: number, c: string, a: number) {
    const n = Math.round(abs(delta) * scale)
    repeat(n, (i) =>
      box(0, (Math.round(y * scale) - (delta > 0 ? i + 1 : -i)) / scale, W, 1 / scale, c, a * (1 - i / n) ** 1.64),
    )
  }

  function fillBelow(p: Path2D, c: string, a = 1) {
    p.lineTo(W, H + 2)
    p.lineTo(0, H + 2)
    p.closePath()
    path(p, c, a)
  }

  function transform(x: number, y: number, angle: number, draw: (ctx: CanvasRenderingContext2D) => void) {
    g.save()
    g.translate(x, y)
    if (angle) g.rotate(angle)
    draw(g)
    g.restore()
  }

  function sprite(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
    const prev = g
    const canvas = surface(Math.ceil(w * scale), Math.ceil(h * scale))
    g = canvas.getContext('2d')!
    g.scale(scale, scale)
    draw(g)
    g = prev
    return canvas
  }
  function stamp(c: HTMLCanvasElement, x: number, y: number, opacity = 1) {
    g.globalAlpha = clamp01(opacity)
    g.drawImage(c, x, y, c.width / scale, c.height / scale)
  }
  function reflect(y: number, depth: number, alpha: number) {
    const h = 2 * Math.round(depth * scale / 2)
    const w = g.canvas.width
    const top = Math.round(y * scale)
    const shore = surface(w, h)
    shore.getContext('2d')!.drawImage(g.canvas, 0, h - top)
    for (let i = 0; i < h; i += 2) {
      const f = i / h
      const drift = (sin(i * 0.41) + sin(i * 0.073)) * (1 + f * 12)
      g.globalAlpha = alpha * (1 - f) ** 1.5 * (0.7 + 0.3 * cos(i * 1.79))
      g.drawImage(shore, 0, h - i - 2, w, 2, drift, (top + i) / scale, W, 2 / scale)
    }
  }
  function ripples(t: number, x: number, y: number, width: number, depth: number, color: string, n = 165) {
    repeat(n, (i) => {
      const u = sin(i * 31.1) * 0.47
      const z = (i * 0.61803) % 1
      const a = sin(i * 131 + t * (1.45 + 0.89 * sin(i))) ** 4
      const b = x + width * u + (4 + z * 7) * cos(0.75 * t + i * 82)
      box(b, y + z * depth + 1.14 * sin(i + 1.51 * t), 2 + 11 * z, 1.1 + z, color, (1 - z * 0.62) * a * 0.68)
    })
  }
  function twinkles(t: number, limit: number) {
    const c = tone('#ffeac2', '#bc6c2b')
    repeat(49, (i) => {
      const x = 16 + ((i * 453.71) % 1171)
      const y = 31 + ((i * 121.07) % limit)
      const a = (0.5 + 0.5 * sin(1.23 * i + t * (1 + 0.45 * sin(i)))) ** 7
      if (a > 0.04) star(x, y, 1.3 + 1.38 * a, c, a * 0.76)
    })
  }
  function shootingStar(t: number, period: number, x: number, y: number, dir: number, c: string) {
    const p = (t % period) / 2.9
    if (p >= 1) return
    transform(x - 247 * p, y + 68 * p, dir, () => {
      const a = sin(Math.PI * p) ** 2
      repeat(26, (i) => box(4 * i, 0, 4.2, 1.75 - 0.048 * i, c, a * (1 - i / 26) ** 2))
      star(0, 0, 2.75, c, a)
    })
  }

  function ridge(points: [number, number][], rough = 1) {
    let j = 0
    const arr: number[] = []
    repeat(W + 1, (x) => {
      if (x > points[j + 1][0]) j++
      const [u, y] = points[j]
      const [v, z] = points[j + 1]
      arr[x] =
        y +
        ((z - y) * (x - u)) / (v - u) +
        rough * (3 * sin(x * 0.043) + 2.6 * cos(x * 0.141) + 1.3 * sin(x * 0.41) + range(-1.7, 1.7))
    })
    return (x: number) => arr[Math.floor(x)]
  }
  function pine(x: number, y: number, h: number, c: string) {
    box(x - h * 0.015, y - h, h * 0.03, h, c)
    const p = new Path2D()
    for (const k of [-1, 1]) {
      p.moveTo(x, y - h * 1.08)
      repeat(22, (i) => {
        p.lineTo(x + k * (i + 2) * range(0.004, 0.01) * h, y - h * (1 - i / 22))
        p.lineTo(x + k * (i + 1) * range(0.002, 0.005) * h, y - h * (1.06 - i / 22))
      })
      p.lineTo(x, y)
      p.lineTo(x, y - h)
    }
    path(p, c)
  }
  function trees(f: (x: number) => number, c: string, h: number) {
    fillBelow(wave(f, 0, W, 1), c)
    for (let x = 0; x < W; x += 1 + random() * h * 0.095) pine(x, f(x) + 4, h * (0.15 + random() ** 2), c)
  }

  return {
    height,
    transform,
    night,
    random,
    range,
    gaussian,
    tone,
    box,
    oval,
    path,
    line,
    tint,
    fleck,
    star,
    glint,
    stars,
    fadeBand,
    fillBelow,
    sprite,
    stamp,
    reflect,
    ripples,
    twinkles,
    shootingStar,
    ridge,
    pine,
    trees,
  }
}

export type Frame = (seconds: number) => void
export type Landscape = (brush: ReturnType<typeof drawing>) => Frame

function baseLayer(canvas: HTMLCanvasElement, night: boolean, seed: number) {
  const scale = canvas.width / W
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  const brush = drawing(ctx, night, scale, seed)
  brush.box(0, 0, W, brush.height, night ? '#080b18' : '#fbfcff')
  return brush
}

export function renderSky(canvas: HTMLCanvasElement, night: boolean) {
  const brush = baseLayer(canvas, night, 141)
  brush.tint(0, 495, 860, 380, brush.tone('#415f93', '#77b2df'), 0.11)
  brush.tint(W, 463, 680, 430, brush.tone('#61578f', '#9ba0dc'), 0.09)
  brush.stars(740)
}

export function renderLandscape(canvas: HTMLCanvasElement, landscape: Landscape, night: boolean, seed: number) {
  const brush = baseLayer(canvas, night, seed)
  const foreground = landscape(brush)
  const backdrop = surface(canvas.width, canvas.height)
  backdrop.getContext('2d')!.drawImage(canvas, 0, 0)
  return (seconds: number) => {
    brush.stamp(backdrop, 0, 0)
    foreground(seconds)
  }
}
