// A menu anchored to a trigger closes on an outside press or Escape only. Scrolls
// and resizes move it with its trigger, so content moving by itself, such as a
// streaming reply, never closes it.
export function bindPopoverEvents({
  anchor,
  menu,
  onAnchorMove,
  onClose,
}: {
  anchor: () => Element | null
  menu: () => Element | null
  onAnchorMove: () => void
  onClose: () => void
}): () => void {
  let frame = 0
  const scheduleAnchorMove = () => {
    window.cancelAnimationFrame(frame)
    frame = window.requestAnimationFrame(onAnchorMove)
  }
  const onDown = (event: MouseEvent) => {
    const target = event.target
    if (target instanceof Node && (anchor()?.contains(target) || menu()?.contains(target))) return
    onClose()
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    onClose()
  }
  const onScroll = (event: Event) => {
    if (event.target instanceof Node && event.target.contains(anchor())) scheduleAnchorMove()
  }
  document.addEventListener('mousedown', onDown)
  document.addEventListener('keydown', onKey)
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', scheduleAnchorMove)
  return () => {
    window.cancelAnimationFrame(frame)
    document.removeEventListener('mousedown', onDown)
    document.removeEventListener('keydown', onKey)
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', scheduleAnchorMove)
  }
}
