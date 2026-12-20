export default async function drive(window) {
  return window.webContents.executeJavaScript('window.scenario()')
}
