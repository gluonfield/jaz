export default async (page) => {
  for (const phase of ['decline', 'declined', 'allow', 'settings']) {
    if (phase !== 'decline') await page.loadURL(page.webContents.getURL())
    await page.webContents.executeJavaScript(`window.consentChecks.${phase}()`)
  }
  return true
}
