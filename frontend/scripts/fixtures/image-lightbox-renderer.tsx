import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { MarkdownImage } from '@/components/session/MarkdownImage'
import { AttachmentTile } from '@/components/session/MessageAttachments'
import { Modal } from '@/components/ui/Modal'

const canvas = document.createElement('canvas')
canvas.width = 240
canvas.height = 120
const inline = canvas.toDataURL()
canvas.height = 1200
const scan = { name: 'scan.png', uri: canvas.toDataURL(), size: 2048 }
const root = createRoot(document.body)

function render(uploading: boolean) {
  flushSync(() => root.render(
    <Modal open title="Gallery" onClose={() => root.unmount()}>
      <MarkdownImage src={inline} alt="Plan" />
      <AttachmentTile attachment={{ ...scan, uploading }} />
    </Modal>,
  ))
}

render(true)
Object.assign(window, { finishUpload: () => render(false) })
