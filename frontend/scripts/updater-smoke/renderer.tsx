import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { UpdateIndicator } from '@/components/update/UpdateIndicator'
import '@/styles/globals.css'

function Fixture() {
  const [clicks, setClicks] = useState(0)
  return (
    <main className="w-[300px] bg-surface p-3 text-ink">
      <button id="interaction" onClick={() => setClicks((value) => value + 1)}>Interactions: {clicks}</button>
      <input aria-label="Draft" />
      <div id="update">
        <UpdateIndicator />
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Fixture />)
