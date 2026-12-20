export default async function drive(window) {
  const contents = window.webContents
  await contents.executeJavaScript('window.chooseRepository()')
  await contents.insertText('Hello')
  return contents.executeJavaScript('window.send()')
}
