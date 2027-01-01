import occtScript from 'occt-import-js/dist/occt-import-js.js?url'
import occtWasm from 'occt-import-js/dist/occt-import-js.wasm?url'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js'
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { extension } from '@/components/canvas/board'
import { cadCamera } from '@/components/canvas/cadCamera'
import { viewCube } from '@/components/canvas/ViewCube'
import '@/components/canvas/cad.css'

type OcctMesh = {
  attributes: { position: { array: number[] }; normal?: { array: number[] } }
  index: { array: number[] }
  color?: [number, number, number]
}
type OcctResult = { success: boolean; meshes: OcctMesh[] }
type OcctReader = (bytes: Uint8Array, params: null) => OcctResult
type Occt = { ReadStepFile: OcctReader; ReadIgesFile: OcctReader; ReadBrepFile: OcctReader }
type Model = { object: THREE.Object3D; zUp: boolean }

declare global {
  interface Window {
    occtimportjs?: (options: { locateFile: (file: string) => string }) => Promise<Occt>
  }
}

let occt: Promise<Occt> | null = null

// occt-import-js ships as a classic script that defines a global factory.
function loadOcct(): Promise<Occt> {
  occt ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = occtScript
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('could not load the CAD reader'))
    document.head.appendChild(script)
  }).then(() => window.occtimportjs!({ locateFile: () => occtWasm }))
  return occt
}

function solid(geometry: THREE.BufferGeometry, color?: THREE.Color): THREE.Group {
  const group = new THREE.Group()
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
  group.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: color ?? new THREE.Color(0xb8bcc4), metalness: 0.35, roughness: 0.45, side: THREE.DoubleSide })))
  if (geometry.getAttribute('position').count < 600000) {
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 28), new THREE.LineBasicMaterial({ color: 0x1f1e1d, transparent: true, opacity: 0.28 })))
  }
  return group
}

async function loadModel(data: ArrayBuffer, kind: string): Promise<Model> {
  if (['step', 'stp', 'iges', 'igs', 'brep', 'brp'].includes(kind)) {
    const reader = await loadOcct()
    const read = kind.startsWith('br') ? reader.ReadBrepFile : kind.startsWith('ig') ? reader.ReadIgesFile : reader.ReadStepFile
    const result = read(new Uint8Array(data), null)
    if (!result.success || !result.meshes.length) throw new Error('no solid geometry in the file')
    const group = new THREE.Group()
    for (const mesh of result.meshes) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.attributes.position.array, 3))
      if (mesh.attributes.normal) geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.attributes.normal.array, 3))
      geometry.setIndex(mesh.index.array)
      // Readers report black for uncoloured faces; treat it as no colour.
      const tinted = mesh.color && mesh.color.some((channel) => channel > 0.02)
      group.add(solid(geometry, tinted ? new THREE.Color().setRGB(...mesh.color!, THREE.LinearSRGBColorSpace) : undefined))
    }
    return { object: group, zUp: true }
  }
  if (kind === 'stl' || kind === 'ply') {
    const geometry = kind === 'stl' ? new STLLoader().parse(data) : new PLYLoader().parse(data)
    // Exported normals are often zero; recompute rather than render black.
    geometry.deleteAttribute('normal')
    return { object: solid(geometry), zUp: true }
  }
  const object = kind === 'obj'
    ? new OBJLoader().parse(new TextDecoder().decode(data))
    : kind === '3mf' ? new ThreeMFLoader().parse(data) : (await new GLTFLoader().parseAsync(data, '')).scene
  if (kind === 'obj') {
    const meshes: THREE.Mesh[] = []
    object.traverse((child) => {
      if (child instanceof THREE.Mesh) meshes.push(child)
    })
    for (const mesh of meshes) {
      mesh.parent!.add(solid(mesh.geometry))
      mesh.removeFromParent()
    }
  }
  return { object, zUp: kind === '3mf' }
}

function showModel(canvas: HTMLCanvasElement, { object, zUp }: Model, signal: AbortSignal) {
  if (zUp) object.rotation.x = -Math.PI / 2
  const box = new THREE.Box3().setFromObject(object)
  object.position.sub(box.getCenter(new THREE.Vector3()))
  const radius = box.getSize(new THREE.Vector3()).length() / 2
  if (!radius) throw new Error('no geometry in the file')

  const scene = new THREE.Scene()
  const key = new THREE.DirectionalLight(0xffffff, 2.4)
  key.position.set(1, 1.6, 1.2)
  const fill = new THREE.DirectionalLight(0xffffff, 0.8)
  fill.position.set(-1.2, -0.4, -0.8)
  scene.add(object, new THREE.HemisphereLight(0xffffff, 0x6b6a65, 2.4), key, fill)

  const navigation = cadCamera(radius)
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  let cube: ReturnType<typeof viewCube> | undefined
  const draw = () => {
    renderer.render(scene, navigation.orbit.object)
    cube?.render(renderer)
  }
  let repaint = 0
  const observer = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = canvas
    if (!width || !height) return
    renderer.setDrawingBufferSize(width, height, Math.min(3, devicePixelRatio * 1.5))
    navigation.resize(width, height)
    draw()
    // Chromium can discard the first WebGL frame while replacing the resized surface.
    cancelAnimationFrame(repaint)
    repaint = requestAnimationFrame(() => {
      repaint = requestAnimationFrame(draw)
    })
  })
  observer.observe(canvas)
  navigation.orbit.addEventListener('change', draw)
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(repaint)
    observer.disconnect()
    navigation.orbit.removeEventListener('change', draw)
    renderer.dispose()
  })
  function connect() {
    navigation.orbit.connect(canvas)
    cube = viewCube(canvas, navigation, draw, renderer.capabilities.getMaxAnisotropy())
    draw()
    return () => {
      navigation.stop()
      navigation.orbit.disconnect()
      cube?.dispose()
      cube = undefined
      if (!signal.aborted) draw()
    }
  }
  return { connect }
}

export default function CadViewer({ load, path, active }: {
  load: (signal: AbortSignal) => Promise<ArrayBuffer>
  path: string
  active: boolean
}) {
  const kind = extension(path)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [viewer, setViewer] = useState<ReturnType<typeof showModel> | string>('Reading…')
  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    setViewer('Reading…')
    const run = async () => {
      const data = await load(signal)
      if (signal.aborted) return
      const model = await loadModel(data, kind)
      if (!signal.aborted) setViewer(showModel(canvas.current!, model, signal))
    }
    run().catch((error: Error) => {
      if (!signal.aborted) setViewer(`Could not open ${kind.toUpperCase()}: ${error.message}`)
    })
    return () => abort.abort()
  }, [load, kind])

  useLayoutEffect(() => {
    if (active && typeof viewer !== 'string') return viewer.connect()
  }, [active, viewer])

  return (
    <div className="cad-viewer relative size-full overflow-hidden" role="region" aria-label="3D model">
      <canvas
        ref={canvas}
        className="size-full"
        tabIndex={active && typeof viewer !== 'string' ? 0 : undefined}
        aria-label="Face views: 1 Front, 2 Back, 3 Top, 4 Bottom, 5 Left, 6 Right"
      />
      {typeof viewer === 'string' && (
        <p role="status" className="absolute inset-0 grid place-items-center p-4 text-center text-xs text-ink-2">{viewer}</p>
      )}
    </div>
  )
}
