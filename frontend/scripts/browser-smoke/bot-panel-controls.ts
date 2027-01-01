const labels = ['Details', 'Side Panel']

const control = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

function checkBounds(button: HTMLButtonElement) {
  const box = button.getBoundingClientRect()
  const title = button.dataset.tooltip || button.title
  const drag = (node: Element) => getComputedStyle(node).getPropertyValue('-webkit-app-region')
  if (box.width < 40 || box.height < 40 || getComputedStyle(button).pointerEvents === 'none' || drag(button.parentElement!) !== 'no-drag' || drag(button) !== 'no-drag') {
    throw new Error(`Unavailable ${title} control`)
  }
  let misses = 0
  let obstruction = ''
  for (let y = Math.ceil(box.top); y < box.bottom; y++) {
    for (let x = Math.ceil(box.left); x < box.right; x++) {
      const hit = document.elementFromPoint(x, y)
      if (button.contains(hit)) continue
      misses++
      obstruction ||= `${hit?.outerHTML.slice(0, 110)} at ${x},${y} in ${JSON.stringify(box)}`
    }
  }
  if (misses) throw new Error(`${title} lost ${misses} points to ${obstruction}`)
  return box.width * box.height
}

async function settle() {
  await new Promise(requestAnimationFrame)
  await Promise.allSettled(document.getAnimations()
    .filter((animation) => animation instanceof CSSTransition && animation.transitionProperty === 'width')
    .map((animation) => animation.finished))
}

async function clickControl(label: string, dx: number, dy: number, open: boolean) {
  const button = control(label)
  const box = button.getBoundingClientRect()
  const x = Math.round(box.left + dx * (box.width - 1))
  const y = Math.round(box.top + dy * (box.height - 1))
  await window.smoke.pointer('mouseMove', x, y)
  await new Promise(requestAnimationFrame)
  let points = checkBounds(button)
  await window.smoke.pointer('mouseDown', x, y)
  await new Promise(requestAnimationFrame)
  points += checkBounds(button)
  await window.smoke.pointer('mouseUp', x, y)
  if (open) {
    await new Promise(requestAnimationFrame)
    points += checkBounds(control(label))
  }
  await settle()
  if (control(label).getAttribute('aria-pressed') !== String(!open)) {
    throw new Error(`${label} missed the pointer at ${x},${y}`)
  }
  return points
}

export async function exercisePanelControls(mode: string) {
  await settle()
  let points = 0
  let clicks = 0
  const offsets = [0, 0.5, 1]
  for (const label of labels) {
    for (const x of offsets) {
      for (const y of offsets) {
        points += await clickControl(label, x, y, false)
        points += await clickControl(label, x, y, true)
        clicks += 2
      }
    }
  }
  console.warn(JSON.stringify({ mode, clicks, points, controls: labels }))
}

export async function exerciseTabWidths(strip: Element, handle: HTMLElement, frames: (name: string) => Promise<void>) {
  await settle()
  const start = Number(handle.getAttribute('aria-valuenow'))
  const drag = async (width: number) => {
    const x = Math.round(handle.getBoundingClientRect().left + 4)
    const dest = x + Number(handle.getAttribute('aria-valuenow')) - width
    await window.smoke.pointer('mouseMove', x, 250)
    await window.smoke.pointer('mouseDown', x, 250)
    await window.smoke.pointer('mouseMove', dest, 250)
    await new Promise(requestAnimationFrame)
    await window.smoke.pointer('mouseUp', dest, 250)
    await settle()
  }
  for (const [name, width, label, keys] of [
    ['wide', 812, 'Side Panel', '⌘⇧S'],
    ['compact', 504, 'Details', '⌘O'],
    ['narrow', 400, 'Side Panel', '⌘⇧S'],
  ] as const) {
    await drag(width)
    const button = control(label)
    const box = button.getBoundingClientRect()
    await window.smoke.pointer('mouseMove', Math.round(box.left + 20), Math.round(box.top + 20))
    await frames('tabs-' + name)
    const tip = document.querySelector('[role=tooltip] kbd')
    if (button.textContent || tip?.textContent !== keys) throw new Error('Expected ' + keys + ' in the tooltip only, saw ' + tip?.textContent)
    const bounds = strip.getBoundingClientRect()
    const last = strip.lastElementChild!
    const pill = last.getBoundingClientRect()
    const title = last.querySelector<HTMLElement>('[aria-selected=true] > span:last-child')!
    const close = last.lastElementChild!.getBoundingClientRect()
    const plus = strip.nextElementSibling!.getBoundingClientRect()
    const card = strip.closest('.panel-card')!.getBoundingClientRect()
    const inside = pill.left >= bounds.left - 1 && pill.right <= bounds.right + 1 && pill.right < plus.left
    if (!inside || Math.abs(card.width - (width - 12)) > 1 || close.right > pill.right || title.getBoundingClientRect().right > close.left) {
      throw new Error('Clipped active tab at ' + JSON.stringify({ card, bounds, pill, close, plus }))
    }
    if (getComputedStyle(title).textOverflow !== 'ellipsis' || (name === 'narrow' && title.scrollWidth <= title.clientWidth)) throw new Error('Missing title truncation')
    console.warn(JSON.stringify({ name, card: card.width, active: pill.width, gap: plus.left - pill.right, text: title.clientWidth, full: title.scrollWidth, shortcut: keys }))
  }
  await drag(start)
}
