import { type Landscape, clamp01, smoothstep, W, repeat, wave } from '@/components/home/scenery/drawing'

const { cos, sin, sqrt, floor, max, abs } = Math
const centerX = 855
const centerY = 2622
const radius = 1694
const sunX = 923
const cloudTop = 900
const horizon = (x: number) => centerY - sqrt(radius ** 2 - (x - centerX) ** 2)

let earth: OffscreenCanvas | undefined

function cloudLayer(random: () => number) {
  const map = new OffscreenCanvas(1500, 391)
  const step = W / map.width
  const g = map.getContext('2d')!
  const pixels = g.createImageData(map.width, map.height)
  const out = pixels.data
  const heights = Float32Array.from({ length: 65536 }, random)
  function noise(x: number, y: number) {
    const a = floor(x)
    const b = floor(y)
    const h = (a + 256 * b) & 65535
    const u = smoothstep(x - a)
    const v = smoothstep(y - b)
    const p = heights[h] * (1 - u) + heights[(h + 1) & 65535] * u
    const q = heights[(h + 256) & 65535] * (1 - u) + heights[(h + 257) & 65535] * u
    return p + (q - p) * v
  }
  for (let i = 0; i < map.width; i++) {
    const x = i * step
    const limit = horizon(x)
    const sun = Math.exp(-(((x - sunX) / 126) ** 2))
    for (let j = max(0, floor((limit - cloudTop) / step)); j < map.height; j++) {
      const z = cloudTop + j * step - limit
      const k = (i + j * map.width) * 4
      const depth = sqrt(abs(z) * 3290)
      const u = (x - 830) / (1.2 - depth * 0.00026)
      const v = depth * 0.55
      const broad = noise(10 + u * 0.008, v * 0.0125)
      const warp = noise(u * 0.018 + 3, v * 0.014)
      const squall = 2.3 * max(0, 1 - Math.hypot((u - 125) * 0.005, (v - 311) * 0.006)) ** 2
      const c = cos(squall)
      const s = sin(squall)
      const a = (u - 125) * c - (v - 311) * s + 128 * warp + 89 * broad
      const b = (u - 125) * s + (v - 311) * c + 34 * warp - 101 * broad
      const coverage =
        0.46 * noise(a * 0.017, b * 0.029) +
        0.26 * noise(a * 0.031 + 4, b * 0.051) +
        0.15 * noise(a * 0.081, b * 0.112) +
        0.09 * noise(a * 0.172, b * 0.18) +
        0.04 * random()
      const clouds = clamp01((coverage + 0.12 * broad - 0.536) * 4.25)
      const near = clamp01(z / 221)
      const rim = Math.exp(-abs(z) / 29)
      const air = clamp01(0.95 * rim + 0.095)
      const shine = clamp01(sun * (1 - near) * 0.78 + sun * 0.28 * random())
      const fleck = (random() - 0.5) * 8
      const mix = clamp01(clouds * 0.9 + air * 0.69 + shine * 0.56)
      const red = 17 + 29 * warp + 32 * near
      const green = 131 + 32 * broad - 74 * near + 23 * warp
      const blue = 224 + 16 * broad - 52 * near
      out[k] = red + (247 - red) * mix + shine * 63 + fleck
      out[k + 1] = green + (251 - green) * mix + shine * 16 + fleck
      out[k + 2] = blue + (255 - blue) * mix - shine * 19 + fleck
      out[k + 3] = clamp01(z + 1) * 255
    }
  }
  g.putImageData(pixels, 0, 0)
  return map
}

export const daybreak: Landscape = (brush) => {
  const { path, tint, oval, random, range, line, box, transform, sprite, stamp, glint } = brush
  const paper = '#fcfdff'
  const ice = '#83caff'
  const ink = '#244678'
  const gold = '#ee9944'
  const white = '#ffffff'
  const sunY = horizon(sunX)
  transform(0, 0, 0, (g) => {
    const sky = g.createRadialGradient(centerX, centerY, radius, centerX, centerY, radius + 371)
    sky.addColorStop(0, '#e9fbff')
    sky.addColorStop(0.025, '#9be3ff')
    sky.addColorStop(0.094, '#76befc')
    sky.addColorStop(0.44, '#cbe2ff')
    sky.addColorStop(0.82, '#f4f8ff')
    sky.addColorStop(1, paper)
    g.globalAlpha = 1
    g.fillStyle = sky
    g.fillRect(0, 0, W, W)
  })
  tint(1014, 874, 320, 161, '#fff1e8', 0.65)
  tint(sunX, sunY, 227, 124, '#ffdc90', 1)
  tint(sunX, sunY, 160, 106, '#ffeac1', 0.98)
  oval(sunX, sunY, 36, 36, '#fffdf4')
  repeat(149, () => {
    const x = range(4, 1196)
    const y = horizon(x) - range(35, 351)
    const r = range(0.38, 1.6)
    oval(x, y, r, r, random() < 0.88 ? white : ink, 0.5)
  })
  transform(0, 0, 0, (g) => {
    g.globalAlpha = 1
    earth ??= cloudLayer(random)
    g.drawImage(earth, 0, cloudTop, W, 313)
  })
  path(wave(horizon), white, 1, 3.6)
  path(
    wave((x) => horizon(x) - 6),
    white,
    0.34,
    2,
  )
  tint(sunX, sunY, 205, 17, '#fff0ae', 0.96)
  tint(sunX, sunY, 76, 44, '#ffffff', 1)

  const satellite = sprite(180, 118, (g) => {
    g.translate(90, 59)
    line(-35, 0, 35, 0, ink, 1, 4)
    for (const d of [1, -1]) {
      transform(0, 0, 0, (c) => {
        c.scale(d, 1)
        for (const u of [24, 53]) {
          path(`M${u} -16h26v32h-26Z`, '#1c4285')
          box(u + 1, -15, 24, 29, d === 1 ? '#4074bf' : '#30539b')
          for (let i = 1; i < 4; i++) line(u + 6.5 * i, -15, u + 6.5 * i, 15, ice, 0.63, 1)
          for (let j = -1; j <= 1; j++) line(u, j * 7.5, u + 26, j * 7.5, white, 0.7, 0.72)
          line(u, -16, u + 26, -16, white, 1, 1.7)
          line(u + 26, -16, u + 26, 16, ink, 1, 1.1)
        }
      })
    }
    path('M-13 -15L-4 -21L13 -21L16 14L5 21H-12Z', ink)
    path('M-11 -14L-4 -21H13L6 -14Z', white)
    path('M6 -14L13 -21V13L6 19Z', ice)
    box(-11, -14, 17, 28, '#f1f5fd')
    box(-11, -5, 17, 19, gold)
    path('M-10 -4L-1 4L-10 12M6 -4L-1 4L6 12', '#fff1c4', 0.89, 1.6)
    oval(-3, -10, 4, 3, ink)
    line(-2, 13, -2, 27, ink, 1, 2.4)
    path('M-16 32Q-5 10 14 24Q-2 38 -16 32', ink)
    path('M-16 32Q-3 25 14 24Q6 38 -16 32', ice)
    line(-7, 29, -3, 38, ink, 1, 0.8)
    oval(-3, 38, 2.1, 2.1, gold)
    line(4, -18, 4, -35, ink, 1, 1.32)
    oval(4, -35, 2, 2, gold)
  })

  return (t) => {
    const p = t * 0.065
    const sx = 216 + 51 * sin(p)
    const sy = horizon(sx) - 135 + 9 * cos(p * 1.72)
    transform(sx, sy, -0.42 + sin(0.22 * t) * 0.047, (g) => {
      g.scale(0.92, 0.92)
      stamp(satellite, -90, -59)
      glint(79, -15, 9 + 6 * sin(t * 1.36), white, 0.95)
    })
    glint(sunX, sunY, 39 + 5 * cos(t * 0.71), white, 0.95, 0.09)
    tint(sunX, sunY - 1, 171 + 32 * sin(t * 0.74), 6, white, 0.94)
    repeat(73, (i) => {
      const u = 876 + ((i * 281.3) % 116)
      const v = horizon(u) + 5 + i * 0.86
      const a = (0.5 + 0.5 * sin(i * 4 + t * 0.9)) ** 5
      line(u - 3, v, u + 3, v, white, 0.78 * a, 1.61)
    })
  }
}
