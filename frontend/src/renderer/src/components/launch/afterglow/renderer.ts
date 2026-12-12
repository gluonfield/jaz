import { FIELD_COUNT, LETTER_COUNT, LINE_COUNT, lettering, seeds } from '@/components/launch/afterglow/geometry'
import { motion, type Scene } from '@/components/launch/afterglow/motion'
import { dot, particles } from '@/components/launch/afterglow/particles'
import { common, HORIZON, quad, reveal, sky } from '@/components/launch/afterglow/sky'

function rgb(css: string) {
  const pen = document.createElement('canvas').getContext('2d')!
  pen.fillStyle = css
  pen.fillRect(0, 0, 1, 1)
  return Array.from(pen.getImageData(0, 0, 1, 1).data.slice(0, 3), (c) => c / 255)
}

export function createAfterglow(canvas: HTMLCanvasElement, scene: Scene) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false })
  if (!gl) return null
  const cleanup: (() => void)[] = []
  const dispose = () => {
    for (const free of cleanup) free()
    cleanup.length = 0
    if (!canvas.isConnected && !gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  try {
    const draw = prepare(gl, canvas, scene, cleanup)
    return { draw, dispose }
  } catch (error) {
    dispose()
    console.warn('Afterglow unavailable', error)
    return null
  }
}

function prepare(gl: WebGLRenderingContext, canvas: HTMLCanvasElement, scene: Scene, cleanup: (() => void)[]) {
  const name = scene.kind === 'launch' ? 'jaz' : scene.kind === 'bot' ? null : scene.name
  const title = name ? lettering(name) : null
  const logo = scene.kind === 'connect' ? lettering('jaz') : null
  const accent = scene.kind === 'bot' ? rgb(scene.tone) : null

  function program(vertex: string, fragment: string, attributes: string[]) {
    const id = gl.createProgram()!
    cleanup.push(() => gl.deleteProgram(id))
    for (const [kind, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind)!
      gl.shaderSource(shader, common + code)
      gl.compileShader(shader)
      gl.attachShader(id, shader)
      gl.deleteShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader compilation failed')
    }
    attributes.forEach((key, i) => gl.bindAttribLocation(id, i, key))
    gl.linkProgram(id)
    if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(id) ?? 'Shader linking failed')
    gl.useProgram(id)
    const at = (key: string) => gl.getUniformLocation(id, key)
    gl.uniform1i(at('frame'), 0)
    gl.uniform1i(at('grain'), 1)
    if (accent) gl.uniform3fv(at('accent'), accent)
    const locations = new Map<string, WebGLUniformLocation>()
    const count = gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS)
    for (let i = 0; i < count; i++) {
      const u = gl.getActiveUniform(id, i)!
      if (u.type === gl.FLOAT) locations.set(u.name, at(u.name)!)
    }
    return {
      group: at('groupId'),
      size: at('size'),
      pointer: at('pointer'),
      touch: at('touch'),
      use(values: Record<string, number>) {
        gl.useProgram(id)
        for (const [key, loc] of locations) gl.uniform1f(loc, values[key])
      },
    }
  }

  const background = program(quad, sky, ['corner'])
  const field = program(particles, dot, ['a', 'b', 'glyph', 'prior'])
  const mask = program(quad, reveal, ['corner'])
  function upload(data: Float32Array) {
    const buffer = gl.createBuffer()!
    cleanup.push(() => gl.deleteBuffer(buffer))
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
    return buffer
  }
  function bind(buffer: WebGLBuffer, slot: number, width: number, stride = 0, offset = 0) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.enableVertexAttribArray(slot)
    gl.vertexAttribPointer(slot, width, gl.FLOAT, false, stride, offset)
  }
  const corners = upload(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]))
  const { dots, lines } = seeds()
  const sand = upload(dots)
  const trails = upload(lines)
  const letters = title && upload(title.points)
  const prior = logo && upload(logo.points)

  function texture(unit: number, wrap: number) {
    const tex = gl.createTexture()!
    cleanup.push(() => gl.deleteTexture(tex))
    gl.activeTexture(unit)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    return tex
  }
  texture(gl.TEXTURE1, gl.REPEAT)
  const noise = Uint8Array.from({ length: 256 * 256 }, () => 256 * Math.random())
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 256, 256, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, noise)
  const image = texture(gl.TEXTURE0, gl.CLAMP_TO_EDGE)
  const frame = gl.createFramebuffer()!
  cleanup.push(() => gl.deleteFramebuffer(frame))
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0)
  gl.blendFunc(gl.ONE, gl.ONE)

  let width = 0
  let height = 0
  let density = 1
  let level = 1
  function resize() {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (!w || !h) return
    const ratio = Math.min(window.devicePixelRatio, 1.85, 1800 / Math.max(w, h))
    width = Math.round(w * ratio)
    height = Math.round(h * ratio)
    canvas.width = width
    canvas.height = height
    level = Math.min(width / 1.18, height)
    density = Math.max(ratio, level / 480)
    gl.viewport(0, 0, width, height)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  }
  resize()
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete Afterglow frame')
  window.addEventListener('resize', resize)
  cleanup.push(() => window.removeEventListener('resize', resize))

  let x = 0
  let y = 0
  let targetX = 0
  let targetY = 0
  let lastMove = -Infinity
  const move = (event: PointerEvent) => {
    const bounds = canvas.getBoundingClientRect()
    targetX = (event.clientX - bounds.left) / bounds.width - 0.5
    targetY = HORIZON - (event.clientY - bounds.top) / bounds.height
    lastMove = performance.now()
  }
  const leave = () => {
    lastMove = -Infinity
    targetX = 0
    targetY = 0
  }
  window.addEventListener('pointermove', move)
  document.addEventListener('pointerleave', leave)
  cleanup.push(() => window.removeEventListener('pointermove', move))
  cleanup.push(() => document.removeEventListener('pointerleave', leave))

  function batch(group: number, primitive: number, count: number) {
    gl.uniform1i(field.group, group)
    gl.drawArrays(primitive, 0, count)
  }
  const start = performance.now() / 1000
  let last = 0
  return (ms: number, opening: number) => {
    const { sweep, ...state } = motion(scene, ms, opening)
    const relax = 1 - Math.exp(-Math.max(0, ms - last) / 155)
    last = ms
    x += (targetX - x) * relax
    y += (targetY - y) * relax
    const brand = 0.21
    const wordScale = title ? Math.min(
      scene.kind === 'launch' ? brand : 0.14,
      0.82 * width / (level * title.width),
      0.22 / title.height,
    ) : 0
    const pull = Math.exp(-Math.max(0, performance.now() - lastMove - 100) / 280)
    const values = {
      ...state,
      clock: start + ms / 1000,
      head: sweep * width / level,
      level, density, wordScale, pull,
      logoScale: logo ? brand : 0,
    }
    function use(pass: typeof field) {
      pass.use(values)
      gl.uniform2f(pass.size, width, height)
      gl.uniform2f(pass.pointer, 2 * x, 2 * y)
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    use(background)
    bind(corners, 0, 2)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    use(field)
    gl.uniform2f(field.touch, targetX * width / level, targetY * height / level)
    gl.enable(gl.BLEND)
    bind(sand, 0, 4, 32)
    bind(sand, 1, 4, 32, 16)
    batch(0, gl.POINTS, 1900)
    batch(1, gl.POINTS, FIELD_COUNT)
    if (letters) {
      bind(letters, 2, 2)
      if (prior) bind(prior, 3, 2)
      batch(2, gl.POINTS, LETTER_COUNT)
      gl.disableVertexAttribArray(2)
      gl.disableVertexAttribArray(3)
    }
    bind(trails, 0, 4, 32)
    bind(trails, 1, 4, 32, 16)
    batch(3, gl.LINES, LINE_COUNT * 2)
    if (state.rush) batch(4, gl.LINES, LINE_COUNT * 2)
    gl.disableVertexAttribArray(1)
    gl.disable(gl.BLEND)

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    use(mask)
    bind(corners, 0, 2)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    return state.door
  }
}
