import { useId, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Segmented } from '@/components/ui/Segmented'
import { VaultItemFormFields } from '@/components/vault/VaultItemFormFields'
import type { VaultItem, VaultItemInput, VaultKind } from '@/lib/api/vault'
import { buildVaultItemPayload, canSaveVaultItem, initialVaultFormValues } from '@/lib/vaultForm'

const KINDS = [
  { value: 'login', label: 'Login' },
  { value: 'card', label: 'Card' },
  { value: 'identity', label: 'Contact' },
  { value: 'secret', label: 'Secret' },
] satisfies { value: VaultKind; label: string }[]

const names = { login: 'login', card: 'card', identity: 'contact', secret: 'environment secret' }

export function VaultItemModal({
  item,
  initialKind,
  allowSecrets,
  saving,
  error,
  onClose,
  onSubmit,
}: {
  item: VaultItem | null
  initialKind: VaultKind
  allowSecrets: boolean
  saving: boolean
  error: string
  onClose: () => void
  onSubmit: (input: VaultItemInput & { kind: VaultKind }) => void
}) {
  const [kind, setKind] = useState(item?.kind ?? initialKind)
  const [values, setValues] = useState(() => initialVaultFormValues({ item }))
  const formId = useId()
  const isEdit = Boolean(item)
  const canSave = !saving && canSaveVaultItem(kind, values, isEdit)
  const close = () => {
    if (!saving) onClose()
  }

  return (
    <Modal
      open
      onClose={close}
      title={`${isEdit ? 'Edit' : 'New'} ${names[kind]}`}
      size="sm"
      className="bg-surface [&_header_h2]:text-[16px]"
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="soft" onClick={close} disabled={saving}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" disabled={!canSave}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : `Save ${kind === 'secret' ? 'secret' : names[kind]}`}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault()
          if (canSave) onSubmit(buildVaultItemPayload(kind, values, isEdit))
        }}
        className="-mt-2 space-y-4"
      >
        {isEdit ? null : (
          <fieldset disabled={saving} className="min-w-0">
            <Segmented
              value={kind}
              options={allowSecrets ? KINDS : KINDS.filter(({ value }) => value !== 'secret')}
              onChange={(next) => {
                if (next === kind) return
                setKind(next)
                setValues(initialVaultFormValues())
              }}
              layoutId="vault-kind"
            />
          </fieldset>
        )}
        <VaultItemFormFields
          key={kind}
          kind={kind}
          values={values}
          item={item}
          disabled={saving}
          onChange={(patch) => setValues((previous) => ({ ...previous, ...patch }))}
        />
        {error ? <p role="alert" className="text-[12px] text-danger">{error}</p> : null}
      </form>
    </Modal>
  )
}
