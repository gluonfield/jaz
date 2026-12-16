import { ipcRenderer } from 'electron'

ipcRenderer.once('jaz:passkey-dialog', (_event, { rpId, image, usb }) => {
  document.querySelector('strong')!.textContent = rpId
  document.querySelector('img')!.src = image
  document.querySelector('aside')!.hidden = !usb
  document.querySelector('button')!.onclick = () => window.close()
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') window.close()
  })
})
