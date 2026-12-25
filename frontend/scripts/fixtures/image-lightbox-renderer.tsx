import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { MarkdownImage } from '@/components/session/MarkdownImage'
import { AttachmentTile } from '@/components/session/MessageAttachments'

const canvas = document.createElement('canvas')
canvas.width = 240
canvas.height = 120
const inline = canvas.toDataURL()
canvas.height = 1200
const attachment = { name: 'scan.png', uri: canvas.toDataURL(), size: 2048 }
const root = createRoot(document.body)
flushSync(() => root.render(
  <>
    <MarkdownImage src={inline} alt="Plan" />
    <AttachmentTile attachment={attachment} />
  </>,
))
