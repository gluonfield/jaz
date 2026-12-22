import type { VaultItem, VaultItemInput, VaultKind } from '@/lib/api/vault'

export function initialVaultFormValues(init?: { item?: VaultItem | null; label?: string; domain?: string }) {
  const item = init?.item
  return {
    label: item?.label ?? init?.label ?? '',
    hints: item?.hints ?? '',
    origins: item?.origins?.join('\n') ?? init?.domain ?? '',
    username: item?.username ?? '',
    password: '',
    totpSecret: '',
    cardholderName: item?.cardholder_name ?? '',
    pan: '',
    expiry: item?.card_exp_month && item.card_exp_year
      ? String(item.card_exp_month).padStart(2, '0') + item.card_exp_year
      : '',
    cvv: '',
    billingAddress: '',
    fullName: '',
    email: item?.email ?? '',
    phone: '',
    addressLines: '',
    postalCode: '',
    country: '',
    secretKey: item?.secret_key ?? '',
    secretValue: '',
  }
}

export type VaultFormValues = ReturnType<typeof initialVaultFormValues>

export function parseCardExpiry(digits: string) {
  if (digits.length !== 4 && digits.length !== 6) return undefined
  const month = Number(digits.slice(0, 2))
  const year = Number(digits.slice(2)) + (digits.length === 4 ? 2000 : 0)
  if (month < 1 || month > 12 || year < 2000 || year > 2100) return undefined
  return { card_exp_month: month, card_exp_year: year }
}

function websites(value: string) {
  return value.split(/[\n,]/).map((site) => site.trim()).filter(Boolean)
}

export function readyVaultItem(
  kind: VaultKind,
  values: VaultFormValues,
  isEdit: boolean,
): (VaultItemInput & { kind: VaultKind }) | undefined {
  const common = { kind, label: values.label.trim(), hints: values.hints.trim() }
  switch (kind) {
    case 'login': {
      const origins = websites(values.origins)
      if (!origins.length || (!isEdit && !values.password)) return
      return {
        ...common,
        origins,
        replace_origins: isEdit || undefined,
        username: values.username.trim(),
        password: values.password || undefined,
        totp_secret: values.totpSecret.trim() || undefined,
      }
    }
    case 'card': {
      const expiry = parseCardExpiry(values.expiry)
      const pan = values.pan.trim() || undefined
      const cvv = values.cvv.trim() || undefined
      if (!expiry || (!isEdit && (!pan || !cvv))) return
      return {
        ...common,
        ...expiry,
        cardholder_name: values.cardholderName.trim(),
        pan,
        cvv,
        billing_address: values.billingAddress.trim() || undefined,
      }
    }
    case 'identity': {
      const fullName = values.fullName.trim()
      const email = values.email.trim()
      if (!isEdit && !fullName && !email) return
      return {
        ...common,
        full_name: fullName || undefined,
        email,
        phone: values.phone.trim() || undefined,
        address_lines: values.addressLines.trim() || undefined,
        postal_code: values.postalCode.trim() || undefined,
        country: values.country.trim() || undefined,
      }
    }
    case 'secret': {
      const origin = values.origins.trim()
      const key = values.secretKey.trim()
      if (!isEdit && (!origin || !key || !values.secretValue.trim())) return
      return {
        ...common,
        origins: isEdit ? undefined : [origin],
        secret_key: isEdit ? undefined : key,
        secret_value: values.secretValue || undefined,
      }
    }
  }
}
