import { Info, Plus } from 'lucide-react'
import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { PaymentCardFace } from '@/components/vault/PaymentCardFace'
import type { VaultItem, VaultKind } from '@/lib/api/vault'
import { parseCardExpiry, type VaultFormValues } from '@/lib/vaultForm'

const control = 'w-full min-w-0 rounded-control border border-border bg-bg px-3 text-ink outline-none placeholder:text-ink-3 focus:border-primary disabled:opacity-60'
const pair = 'grid grid-cols-2 items-start gap-3'

function VaultField({ label, optional, hint, children, ...input }: Omit<InputHTMLAttributes<HTMLInputElement>, 'children'> & {
  label: string
  optional?: boolean
  hint?: string
  children?: (description: string | undefined) => ReactNode
}) {
  const id = useId()
  const description = hint ? id : undefined
  return (
    <label className="grid min-w-0 gap-1.5 text-[13px]">
      <span className="font-medium text-ink-2">
        {label}{optional ? <span className="font-normal text-ink-3"> (optional)</span> : null}
      </span>
      {children ? children(description) : (
        <input autoComplete="off" aria-describedby={description} className={`${control} h-9`} {...input} />
      )}
      {hint ? <span id={id} className="text-[12px] leading-relaxed text-ink-3">{hint}</span> : null}
    </label>
  )
}

function cardBrand(pan: string) {
  if (/^4/.test(pan)) return 'Visa'
  if (/^3[47]/.test(pan)) return 'Amex'
  if (/^5[1-5]/.test(pan) || (pan.length >= 4 && pan.slice(0, 4) >= '2221' && pan.slice(0, 4) <= '2720')) return 'Mastercard'
  if (/^(6011|65|64[4-9])/.test(pan)) return 'Discover'
  if (/^35(2[89]|[3-8]\d)/.test(pan)) return 'JCB'
  if (/^3([68]|0[0-5])/.test(pan)) return 'Diners'
}

function CardExpiryField({ digits, onChange }: { digits: string; onChange: (digits: string) => void }) {
  const expiry = parseCardExpiry(digits)
  const year = digits.length === 6 && expiry ? digits.slice(-2) : digits.slice(2)
  return (
    <VaultField
      label="Expiry"
      placeholder="MM / YY"
      inputMode="numeric"
      required
      value={year ? `${digits.slice(0, 2)} / ${year}` : digits}
      onChange={(event) => {
        const next = event.target.value.replace(/[\s/]/g, '')
        if (/^\d{0,6}$/.test(next)) onChange(next)
      }}
      aria-invalid={(digits.length === 4 || digits.length === 6) && !expiry}
      hint={(digits.length === 4 || digits.length === 6) && !expiry ? 'Enter a valid expiry date.' : undefined}
    />
  )
}

const usage = {
  login: 'Agents can autofill this login on the websites listed above.',
  card: 'Each card autofill requires your approval.',
  identity: 'Agents can autofill these details in browser forms.',
  secret: 'Cloud environments can use this secret through a declared binding.',
}

export function VaultItemFormFields({ kind, values, item, disabled, onChange }: {
  kind: VaultKind
  values: VaultFormValues
  item?: VaultItem | null
  disabled?: boolean
  onChange: (patch: Partial<VaultFormValues>) => void
}) {
  const [billingOpen, setBillingOpen] = useState(Boolean(item?.billing_summary))
  const [typingCardNumber, setTypingCardNumber] = useState(false)
  const isEdit = Boolean(item)
  const bind = (key: keyof VaultFormValues) => ({
    value: values[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ [key]: event.target.value }),
  })
  const panDigits = values.pan.replace(/\D/g, '')

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3.5">
      {kind === 'login' ? (
        <>
          <VaultField label="Websites" hint="One website per line. Autofill uses the exact site origin.">
            {(description) => (
              <textarea
                {...bind('origins')}
                aria-describedby={description}
                className={`${control} resize-y py-2`}
                rows={2}
                placeholder="example.com"
                required
              />
            )}
          </VaultField>
          <VaultField label="Username or email" optional placeholder="name@example.com" {...bind('username')} />
          <VaultField
            label="Password"
            type="password"
            required={!isEdit}
            optional={isEdit}
            autoComplete="new-password"
            hint={isEdit ? 'Leave blank to keep the saved password.' : 'You can replace this password after saving.'}
            {...bind('password')}
          />
          <VaultField
            label="2FA secret"
            optional
            type="password"
            placeholder={item?.has_totp ? 'Enter a new secret to replace the saved one' : undefined}
            {...bind('totpSecret')}
          />
        </>
      ) : null}

      {kind === 'card' ? (
        <>
          <PaymentCardFace
            className="mx-auto"
            card={{
              ...parseCardExpiry(values.expiry),
              card_brand: values.pan ? cardBrand(panDigits) : item?.card_brand,
              card_last4: values.pan
                ? (!typingCardNumber && panDigits.length >= 12 && panDigits.length <= 19 ? panDigits.slice(-4) : undefined)
                : item?.card_last4,
              cardholder_name: values.cardholderName,
            }}
          />
          <VaultField
            label="Card number"
            type="password"
            inputMode="numeric"
            required={!isEdit}
            placeholder={isEdit ? `•••• ${item?.card_last4 ?? ''} (leave blank to keep)` : undefined}
            onFocus={() => setTypingCardNumber(true)}
            onBlur={() => setTypingCardNumber(false)}
            {...bind('pan')}
          />
          <div className={pair}>
            <CardExpiryField digits={values.expiry} onChange={(expiry) => onChange({ expiry })} />
            <VaultField
              label="Security code"
              type="password"
              inputMode="numeric"
              required={!isEdit}
              placeholder={isEdit ? 'Leave blank to keep' : 'CVV'}
              {...bind('cvv')}
            />
          </div>
          <div className={pair}>
            <VaultField label="Name on card" optional {...bind('cardholderName')} />
            <VaultField label="Nickname" optional placeholder="e.g. Travel" {...bind('label')} />
          </div>
          {billingOpen ? (
            <VaultField label="Billing address" optional hint={item?.billing_summary ? 'Leave blank to keep the saved billing address.' : undefined}>
              {(description) => (
                <textarea {...bind('billingAddress')} aria-describedby={description} rows={2} className={`${control} resize-y py-2`} />
              )}
            </VaultField>
          ) : (
            <Button variant="soft" onClick={() => setBillingOpen(true)}>
              <Plus size={14} aria-hidden /> Add billing address
            </Button>
          )}
        </>
      ) : null}

      {kind === 'identity' ? (
        <>
          <VaultField label="Full name" optional={isEdit} placeholder={isEdit ? 'Leave blank to keep' : undefined} {...bind('fullName')} />
          <VaultField label="Address" optional hint={isEdit ? 'Leave blank to keep the saved address.' : undefined}>
            {(description) => (
              <textarea
                {...bind('addressLines')}
                aria-describedby={description}
                className={`${control} resize-y py-2`}
                rows={2}
                placeholder="Street, city and region"
              />
            )}
          </VaultField>
          <div className={pair}>
            <VaultField label="Country" optional placeholder={isEdit ? 'Leave blank to keep' : undefined} {...bind('country')} />
            <VaultField label="Postal code" optional placeholder={isEdit ? 'Leave blank to keep' : undefined} {...bind('postalCode')} />
          </div>
          <div className={pair}>
            <VaultField label="Phone" optional type="tel" placeholder={isEdit ? 'Leave blank to keep' : undefined} {...bind('phone')} />
            <VaultField label="Email address" optional type="email" {...bind('email')} />
          </div>
          {!isEdit ? <p className="text-[12px] text-ink-3">Enter a full name or email address.</p> : null}
        </>
      ) : null}

      {kind === 'secret' ? (
        <>
          <VaultField
            label="Secret key"
            required
            readOnly={isEdit}
            placeholder="SERVICE_API_KEY"
            hint="Use the key declared by the Cloud environment."
            {...bind('secretKey')}
          />
          {!isEdit ? (
            <VaultField
              label="Allowed website"
              type="url"
              required
              placeholder="https://api.example.com"
              hint="Enter the HTTPS site for the environment’s secret binding."
              {...bind('origins')}
            />
          ) : null}
          <VaultField
            label="Secret value"
            type="password"
            required={!isEdit}
            optional={isEdit}
            autoComplete="new-password"
            hint={isEdit ? 'Leave blank to keep the saved value.' : 'You can replace this value after saving.'}
            {...bind('secretValue')}
          />
        </>
      ) : null}

      {kind !== 'card' ? <VaultField label="Label" optional {...bind('label')} /> : null}
      <VaultField
        label="Hints"
        optional
        hint={kind === 'secret' ? 'Describe when this secret is used.' : 'Tell agents when to use this entry.'}
        {...bind('hints')}
      />
      <p className="flex items-center gap-2 rounded-control bg-surface-2 px-3 py-2 text-[12px] leading-relaxed text-ink-2">
        <Info className="size-4 shrink-0" aria-hidden="true" />
        {usage[kind]}
      </p>
    </fieldset>
  )
}
