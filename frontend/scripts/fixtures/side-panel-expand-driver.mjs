export default async function drive(window) {
  window.setContentSize(1440, 860)
  return window.webContents.executeJavaScript('window.scenario()')
}
