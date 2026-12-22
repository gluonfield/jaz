export default async function drive(window) {
  return window.webContents.executeJavaScript(`
    const requestFrame = window.requestAnimationFrame.bind(window)
    let clock = performance.now()
    let last
    performance.now = () => clock
    window.requestAnimationFrame = (callback) => requestFrame((timestamp) => {
      if (timestamp !== last) {
        clock += 1000 / 60
        last = timestamp
      }
      callback(clock)
    })
    window.scenario()
  `)
}
