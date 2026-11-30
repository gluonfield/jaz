import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Card, EditRow, Row, Section } from '@/components/environments/EnvironmentParts'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import {
  deleteEnvironmentUserSecret,
  setEnvironmentUserSecret,
  type EnvironmentUserSecret,
} from '@/lib/api/cloudEnvironments'
import { secretHost } from '@/lib/cloudEnvironments'
import { keys } from '@/lib/query/keys'

export function EnvironmentUserSecretsSection({ slots, onChange }: {
  slots: EnvironmentUserSecret[]
  onChange: (slots: EnvironmentUserSecret[]) => void
}) {
  return (
    <Section
      title="Required personal secrets"
      info="Each person supplies their own value in the Cloud Vault. The environment adds the header for the selected host."
      action={<Button size="sm" onClick={() => onChange([...slots, { id: crypto.randomUUID(), host: '', header: 'Authorization' }])}>Add</Button>}
    >
      {slots.length ? (
        <Card>
          {slots.map((slot) => {
            const fields = [
              { key: 'name', label: 'Name' },
              { key: 'host', label: 'Host' },
              { key: 'header', label: 'Header' },
              { key: 'header_prefix', label: 'Header value prefix' },
              { key: 'path_prefix', label: 'Path prefix' },
              { key: 'description', label: 'Instructions' },
            ] as const
            return (
              <EditRow key={slot.id} label={slot.name || 'New secret slot'} summary={slot.host}>
                <div className="grid gap-2 sm:grid-cols-2">
                  {fields.map(({ key, label }) => (
                    <label key={key} className="block min-w-0 text-[12px] text-ink-3">
                      {label}
                      <Input
                        value={slot[key] ?? ''}
                        onChange={(event) => onChange(slots.map((item) => item.id === slot.id ? { ...item, [key]: event.target.value } : item))}
                        onBlur={key === 'host' ? () => {
                          const host = secretHost(slot.host)
                          if (host) onChange(slots.map((item) => item.id === slot.id ? { ...item, host } : item))
                        } : undefined}
                      />
                    </label>
                  ))}
                </div>
                <Button size="sm" variant="danger" onClick={() => onChange(slots.filter(({ id }) => id !== slot.id))}>Remove slot</Button>
              </EditRow>
            )
          })}
        </Card>
      ) : null}
    </Section>
  )
}

export function EnvironmentUserSecretsDialog({ workspaceID, id, slots, onClose }: {
  workspaceID: string
  id: string
  slots: EnvironmentUserSecret[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [values, setValues] = useState<Record<string, string>>({})
  const [configured, setConfigured] = useState(() => new Set(slots.filter((slot) => slot.configured).map(({ id }) => id)))
  const change = useMutation({
    mutationFn: ({ slot, value }: { slot: string; value?: string }) => value === undefined
      ? deleteEnvironmentUserSecret(workspaceID, id, slot)
      : setEnvironmentUserSecret(workspaceID, id, slot, value),
    onSuccess: (_, { slot, value }) => {
      setConfigured((current) => {
        const next = new Set(current)
        if (value === undefined) next.delete(slot)
        else next.add(slot)
        return next
      })
      setValues((current) => ({ ...current, [slot]: '' }))
      void queryClient.invalidateQueries({ queryKey: keys.cloudEnvironments })
      void queryClient.invalidateQueries({ queryKey: keys.vaultRoot })
    },
  })

  return (
    <Modal open onClose={onClose} title="Personal secrets" description="Values are stored in your Cloud Vault." size="md">
      <Card>
        {slots.map((slot) => (
          <Row key={slot.id} label={slot.name || slot.id} info={slot.description}>
            <div className="min-w-0 space-y-1">
              <p className="text-[12px] text-ink-3">{slot.header} · {slot.host}</p>
              <div className="flex items-center gap-1">
                <Input
                  aria-label={slot.name || slot.id}
                  placeholder={configured.has(slot.id) ? 'Replace value' : 'Enter value'}
                  type="password"
                  autoComplete="off"
                  value={values[slot.id] ?? ''}
                  onChange={(event) => setValues({ ...values, [slot.id]: event.target.value })}
                />
                <Button size="sm" disabled={!values[slot.id] || change.isPending} onClick={() => change.mutate({ slot: slot.id, value: values[slot.id] })}>Save</Button>
                {configured.has(slot.id) ? <Button size="sm" variant="danger" disabled={change.isPending} onClick={() => change.mutate({ slot: slot.id })}>Remove</Button> : null}
              </div>
            </div>
          </Row>
        ))}
      </Card>
      {change.isError ? <p role="alert" className="mt-2 text-[13px] text-danger">{change.error.message}</p> : null}
    </Modal>
  )
}
