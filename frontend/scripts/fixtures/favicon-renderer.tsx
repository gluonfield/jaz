import { createRoot } from 'react-dom/client'
import { Favicon } from '@/components/ui/Favicon'

document.addEventListener('load', ({ target }) => {
  if (target instanceof HTMLImageElement && new URL(target.src).hostname === 'www.google.com') {
    target.parentElement!.dataset.googleLoad = `${target.naturalWidth} ${getComputedStyle(target).visibility}`
  }
}, true)

new MutationObserver(() => {
  for (const image of document.images) image.loading = 'eager'
}).observe(document.body, { childList: true, subtree: true })

createRoot(document.body).render(<>
  <p id="missing"><Favicon url="https://missing.example/" /></p>
  <p id="cached"><Favicon url="https://cached.example/" /></p>
  <p id="direct"><Favicon url="https://direct.example/" /></p>
</>)
