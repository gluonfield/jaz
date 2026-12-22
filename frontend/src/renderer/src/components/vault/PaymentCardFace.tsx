import { CreditCard } from 'lucide-react'
import type { VaultItem } from '@/lib/api/vault'
import './payment-card-face.css'

type CardFace = Pick<VaultItem, 'card_brand' | 'card_last4' | 'cardholder_name' | 'card_exp_month' | 'card_exp_year'>

export function PaymentCardFace({ card, className = '' }: { card: CardFace; className?: string }) {
  const network = card.card_brand?.toLowerCase()
  const brand = network && network !== 'card' ? card.card_brand : undefined
  const expiry = card.card_exp_month && card.card_exp_year
    ? `${String(card.card_exp_month).padStart(2, '0')}/${String(card.card_exp_year).slice(-2)}`
    : 'MM/YY'

  return (
    <div className={`vault-payment-card ${className}`} data-network={network}>
      <div className="vault-payment-card__face">
        <div className="flex items-center justify-between">
          <span className="vault-payment-card__chip" aria-hidden="true" />
          {network === 'mastercard' ? (
            <span className="vault-payment-card__mastercard" role="img" aria-label="Mastercard" />
          ) : brand ? (
            <span className="vault-payment-card__network">{brand}</span>
          ) : (
            <CreditCard className="w-[10cqi]" aria-hidden="true" />
          )}
        </div>
        <div className="vault-payment-card__number">
          <span className="sr-only">{card.card_last4 ? `Card ending in ${card.card_last4}` : 'Card number masked'}</span>
          <span aria-hidden="true">•••• •••• •••• {card.card_last4 || '••••'}</span>
        </div>
        <div className="flex min-w-0 items-end justify-between gap-2">
          <div className="min-w-0">
            <span className="vault-payment-card__label">Cardholder</span>
            <div className="truncate uppercase">{card.cardholder_name || '—'}</div>
          </div>
          <div className="shrink-0 text-right tabular-nums">
            <span className="vault-payment-card__label">Expires</span>
            {expiry}
          </div>
        </div>
      </div>
    </div>
  )
}
