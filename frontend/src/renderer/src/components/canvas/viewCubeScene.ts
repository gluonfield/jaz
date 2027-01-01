import * as THREE from 'three'

export const margin = 80
export const views = {
  Front: new THREE.Vector3(0, 0, 1),
  Back: new THREE.Vector3(0, 0, -1),
  Top: new THREE.Vector3(0, 1, 0),
  Bottom: new THREE.Vector3(0, -1, 0),
  Left: new THREE.Vector3(-1, 0, 0),
  Right: new THREE.Vector3(1, 0, 0),
}

const boxOrder = ['Right', 'Left', 'Top', 'Bottom', 'Front', 'Back'] as const
const hoverColor = 0xa6baf7

function label(size: number, paint: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.textAlign = 'center'
  paint(ctx)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function face(name: string, anisotropy: number) {
  const map = label(128, (ctx) => {
    ctx.fillStyle = '#f4f5f7'
    ctx.fillRect(0, 0, 128, 128)
    ctx.strokeStyle = '#c5cbd3'
    ctx.strokeRect(0, 0, 128, 128)
    ctx.font = '600 24px "Inter Variable", Arial, sans-serif'
    ctx.fillStyle = '#334155'
    ctx.fillText(name.toUpperCase(), 64, 76)
  })
  map.anisotropy = anisotropy
  return new THREE.MeshBasicMaterial({ map, transparent: true, opacity: 0.78 })
}

function axis(name: string, direction: THREE.Vector3, color: string) {
  const arrow = new THREE.ArrowHelper(direction, new THREE.Vector3(), 70, color, 5, 4)
  for (const material of [arrow.line.material, arrow.cone.material].flat()) {
    material.depthWrite = false
  }
  const map = label(64, (ctx) => {
    ctx.font = '600 48px "Inter Variable", Arial, sans-serif'
    ctx.textBaseline = 'middle'
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 6
    ctx.strokeText(name, 32, 34)
    ctx.fillStyle = color
    ctx.fillText(name, 32, 34)
  })
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, depthWrite: false, toneMapped: false }))
  sprite.position.copy(direction).multiplyScalar(62)
  sprite.center.set(0.5, -0.25)
  sprite.scale.set(16, 16, 1)
  sprite.renderOrder = 1
  return { arrow, sprite }
}

export function viewCubeScene(orientation: THREE.Quaternion, anisotropy: number) {
  const camera = new THREE.OrthographicCamera(-margin, margin, margin, -margin, 0.1, 400)
  const scene = new THREE.Scene()
  const geometry = new THREE.BoxGeometry()
  const faces = boxOrder.map((name) => face(name, anisotropy))
  const cube = new THREE.Mesh(geometry, faces)
  cube.scale.setScalar(60)
  scene.add(cube)

  const highlight = new THREE.MeshBasicMaterial({ color: hoverColor, transparent: true, opacity: 0.6 })
  const signs = [-1, 0, 1]
  for (const x of signs) {
    for (const y of signs) {
      for (const z of signs) {
        const direction = new THREE.Vector3(x, y, z)
        if (direction.lengthSq() < 2) continue
        const box = new THREE.Mesh(geometry, highlight)
        box.visible = false
        box.position.copy(direction).multiplyScalar(0.38)
        box.scale.set(x ? 0.25 : 0.5, y ? 0.25 : 0.5, z ? 0.25 : 0.5).multiplyScalar(1.01)
        cube.add(box)
      }
    }
  }

  // The model loader rotates Z-up CAD into Three's Y-up scene.
  const frame = new THREE.Group()
  frame.rotation.x = -Math.PI / 2
  const axes = [
    axis('X', new THREE.Vector3(1, 0, 0), '#dc3434'),
    axis('Y', new THREE.Vector3(0, 1, 0), '#229447'),
    axis('Z', new THREE.Vector3(0, 0, 1), '#2864df'),
  ]
  for (const { arrow, sprite } of axes) frame.add(arrow, sprite)
  scene.add(frame)
  scene.updateMatrixWorld()

  const ray = new THREE.Raycaster()
  function align() {
    camera.quaternion.copy(orientation)
    camera.position.set(0, 0, 200).applyQuaternion(orientation)
    camera.updateMatrixWorld()
  }

  function pick(point?: THREE.Vector2) {
    if (!point) return
    align()
    ray.setFromCamera(point, camera)
    const hit = ray.intersectObject(cube)[0]
    if (!hit?.face) return
    return hit.object === cube ? views[boxOrder[hit.face.materialIndex]] : hit.object.position
  }

  let pointer: THREE.Vector2 | undefined
  let selected: THREE.Vector3 | undefined
  function hover(point?: THREE.Vector2) {
    pointer = point
    const direction = pick(point)
    if (selected === direction) return false
    selected = direction
    faces.forEach((face, i) => face.color.set(views[boxOrder[i]] === direction ? hoverColor : 0xffffff))
    for (const box of cube.children) box.visible = box.position === direction
    return true
  }

  const viewport = new THREE.Vector4()
  function render(renderer: THREE.WebGLRenderer) {
    align()
    if (pointer) hover(pointer)
    const { autoClear, toneMapping } = renderer
    renderer.getViewport(viewport)
    const size = margin * 2
    try {
      renderer.autoClear = false
      renderer.clearDepth()
      renderer.setViewport(viewport.x + viewport.z - size, viewport.y + viewport.w - size, size, size)
      renderer.toneMapping = THREE.NeutralToneMapping
      renderer.render(scene, camera)
    } finally {
      renderer.toneMapping = toneMapping
      renderer.setViewport(viewport)
      renderer.autoClear = autoClear
    }
  }

  function dispose() {
    geometry.dispose()
    for (const material of faces) {
      material.map!.dispose()
      material.dispose()
    }
    highlight.dispose()
    for (const { arrow, sprite } of axes) {
      arrow.dispose()
      sprite.material.map!.dispose()
      sprite.material.dispose()
    }
  }

  return { render, pick, hover, dispose }
}
