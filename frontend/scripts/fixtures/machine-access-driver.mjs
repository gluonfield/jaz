export default async function drive(window) {
  const contents = window.webContents
  const before = await contents.executeJavaScript('window.prepare()')
  await contents.insertText('Start here')
  const after = await contents.executeJavaScript('window.send()')
  window.setSize(390, 600)
  const locked = await contents.executeJavaScript('window.duringLaunch()')
  return { ...before, ...after, locked }
}
