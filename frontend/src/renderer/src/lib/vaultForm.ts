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

export function canSaveVaultItem(kind: VaultKind, values: VaultFormValues, isEdit: boolean) {
  switch (kind) {
    case 'login':
      return websites(values.origins).length > 0 && (isEdit || !!values.password)
    case 'card':
      return !!parseCardExpiry(values.expiry) && (isEdit || !!(values.pan.trim() && values.cvv.trim()))
    case 'identity':
      return isEdit || !!(values.fullName.trim() || values.email.trim())
    case 'secret':
      return isEdit || !!(values.secretKey.trim() && values.secretValue.trim() && values.origins.trim())
  }
}

export function buildVaultItemPayload(
  kind: VaultKind,
  values: VaultFormValues,
  isEdit: boolean,
): VaultItemInput & { kind: VaultKind } {
  const common = { kind, label: values.label.trim(), hints: values.hints.trim() }
  switch (kind) {
    case 'login':
      return {
        ...common,
        origins: websites(values.origins),
        replace_origins: isEdit || undefined,
        username: values.username.trim(),
        password: values.password || undefined,
        totp_secret: values.totpSecret.trim() || undefined,
      }
    case 'card':
      return {
        ...common,
        ...parseCardExpiry(values.expiry),
        cardholder_name: values.cardholderName.trim(),
        pan: values.pan.trim() || undefined,
        cvv: values.cvv.trim() || undefined,
        billing_address: values.billingAddress.trim() || undefined,
      }
    case 'identity':
      return {
        ...common,
        full_name: values.fullName.trim() || undefined,
        email: values.email.trim(),
        phone: values.phone.trim() || undefined,
        address_lines: values.addressLines.trim() || undefined,
        postal_code: values.postalCode.trim() || undefined,
        country: values.country.trim() || undefined,
      }
    case 'secret':
      return {
        ...common,
        origins: isEdit ? undefined : [values.origins.trim()],
        secret_key: isEdit ? undefined : values.secretKey.trim(),
        secret_value: values.secretValue || undefined,
      }
  }
}
