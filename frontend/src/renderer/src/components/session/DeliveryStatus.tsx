import { CircleAlert, Clock } from 'lucide-react'
import { createContext, useContext } from 'react'
import type { MessageDelivery } from '@/lib/api/types'
import { MESSAGE_ACTION_ROW } from './MessageActions'

export const MessageDeliveryActions = createContext<{
  retry: (id: string) => void
  discard: (id: string) => void
} | null>(null)

const ACTION = 'relative cursor-pointer rounded transition-colors duration-150 before:absolute before:-inset-2 before:content-[\'\'] active:scale-[0.96]'

// A send the server has yet to answer; one answered at once never shows it.
// `labelClassName` lets a narrow chat keep only the clock.
export function SendingStatus({ labelClassName }: { labelClassName?: string }) {
  return (
    <p role="status" className={`${MESSAGE_ACTION_ROW} shrink-0 animate-[delivery-wait_0.2s_ease-out_0.4s_backwards] gap-1 whitespace-nowrap text-ink-3`}>
      <Clock size={11} aria-hidden />
      <span className={labelClassName}>Sending…</span>
    </p>
  )
}

// Stands where a message's copy and time do while the server has not answered
// or has refused it. A refused one stays, with the way to send it again.
export function DeliveryStatus({ delivery }: { delivery: MessageDelivery }) {
  const actions = useContext(MessageDeliveryActions)
  if (delivery.state === 'sending') return <SendingStatus />
  return (
    <p role={delivery.state === 'pending' ? 'status' : 'alert'} className={`${MESSAGE_ACTION_ROW} gap-3`}>
      {delivery.state === 'pending' ? (
        <span className="flex items-center gap-1 whitespace-nowrap text-ink-3"><Clock size={12} aria-hidden />Pending delivery</span>
      ) : (
        <>
          <span className="flex items-center gap-1 whitespace-nowrap text-danger" title={delivery.error}>
            <CircleAlert size={12} aria-hidden />
            Not sent
          </span>
          <button type="button" className={`${ACTION} font-medium text-ink link-line`} onClick={() => actions?.retry(delivery.id)}>
            Retry
          </button>
        </>
      )}
      <button type="button" className={`${ACTION} text-ink-3 hover:text-ink`} onClick={() => actions?.discard(delivery.id)}>
        Delete
      </button>
    </p>
  )
}
