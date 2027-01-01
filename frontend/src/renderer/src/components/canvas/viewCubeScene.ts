import * as THREE from 'three'

const hover = 0xa6baf7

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
    ctx.fillText(name, 64, 76)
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

export function viewCubeScene(anisotropy: number) {
  const scene = new THREE.Scene()
  const geometry = new THREE.BoxGeometry()
  const faces = ['RIGHT', 'LEFT', 'TOP', 'BOTTOM', 'FRONT', 'BACK'].map((name) => face(name, anisotropy))
  const cube = new THREE.Mesh(geometry, faces)
  cube.scale.setScalar(60)
  scene.add(cube)

  const region = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: hover, transparent: true, opacity: 0.6 }))
  region.visible = false
  const signs = [-1, 0, 1]
  for (const x of signs) {
    for (const y of signs) {
      for (const z of signs) {
        if (Math.abs(x) + Math.abs(y) + Math.abs(z) < 2) continue
        const box = region.clone()
        box.position.set(x, y, z).multiplyScalar(0.38)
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
  function pick(camera: THREE.Camera, point: THREE.Vector2) {
    ray.setFromCamera(point, camera)
    const hit = ray.intersectObject<typeof cube | typeof region>(cube)[0]
    if (!hit?.face) return
    const { material, position } = hit.object
    return Array.isArray(material)
      ? { target: material[hit.face.materialIndex], direction: hit.face.normal }
      : { target: hit.object, direction: position }
  }

  type Target = THREE.Mesh | THREE.MeshBasicMaterial
  let selected: Target | undefined
  function highlight(target?: Target) {
    if (target === selected) return false
    if (selected instanceof THREE.Mesh) selected.visible = false
    else selected?.color.set(0xffffff)
    if (target instanceof THREE.Mesh) target.visible = true
    else target?.color.set(hover)
    selected = target
    return true
  }

  function dispose() {
    geometry.dispose()
    for (const material of faces) {
      material.map!.dispose()
      material.dispose()
    }
    region.material.dispose()
    for (const { arrow, sprite } of axes) {
      arrow.dispose()
      sprite.material.map!.dispose()
      sprite.material.dispose()
    }
  }

  return { scene, pick, highlight, dispose }
}
