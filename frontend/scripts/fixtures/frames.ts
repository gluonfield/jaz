export const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

export async function until<T>(label: string, check: () => T) {
  const deadline = performance.now() + 8000
  for (;;) {
    const value = check()
    if (value) return value
    if (performance.now() > deadline) throw new Error(`${label}: ${document.body.innerText.slice(-300)}`)
    await frame()
  }
}
