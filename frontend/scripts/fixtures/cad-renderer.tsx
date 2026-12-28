import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Vector3 } from 'three'
import { cadCamera } from '@/components/canvas/cadCamera'
import { ViewCube } from '@/components/canvas/ViewCube'
import styles from '../../src/renderer/src/components/canvas/cad.css?raw'

const navigation = cadCamera(10)
const { orbit } = navigation
const camera = orbit.object
navigation.resize(640, 320)
const root = createRoot(document.body)
flushSync(() => root.render(
  <div className="cad-viewer absolute inset-0">
    <style>{styles}</style>
    <ViewCube navigation={navigation} />
  </div>,
))

const button = (title: string) => document.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!
const facing = () => {
  const { x, y, width, height } = document.querySelector('.cad-cube')!.getBoundingClientRect()
  return document.elementFromPoint(x + width / 2, y + height / 2)?.textContent
}

Object.assign(window, {
  scenario() {
    document.documentElement.classList.add('jaz-no-effects')
    const target = new Vector3(3, 4, -1)
    orbit.target.copy(target)
    camera.position.copy(target).add(new Vector3(-5, 0, 0))
    orbit.update()
    const dragged = facing()
    const position = camera.position.clone()
    navigation.resize(320, 640)
    const steady = camera.position.equals(position) && orbit.target.equals(target)
    const views = ['Top', 'Bottom', 'Front', 'Back', 'Left', 'Right'].map((name) => {
      button(name).click()
      const offset = camera.position.clone().sub(target)
      return [facing(), ...offset.toArray().map((n) => Math.round(n * 10000) / 10000 || 0)]
    })
    button('Fit to view').click()
    camera.updateMatrixWorld()
    const edge = new Vector3(0, 0, -10).project(camera)
    return { dragged, steady, views, centered: orbit.target.length() === 0, fits: edge.x > 0.8 && edge.x < 1 }
  },
})
