import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Card, EditRow, Hint, Row, Section } from '@/components/environments/EnvironmentParts'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { DisclosureTrigger } from '@/components/ui/DisclosureTrigger'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { MenuRow, Popover } from '@/components/ui/Popover'
import { useToast } from '@/components/ui/toast'
import {
  removeEnvironmentTailscaleKey,
  revokeEnvironmentSecret,
  setEnvironmentSecret,
  setEnvironmentTailscaleKey,
  type CloudEnvironmentDetail,
  type EnvironmentHTTPSecret,
  type EnvironmentVariable,
} from '@/lib/api/cloudEnvironments'
import { secretHost } from '@/lib/cloudEnvironments'
import { keys } from '@/lib/query/keys'

// Stored values change outside the draft, so each write reloads the environment.
function useStoredValue<T>(environmentId: string, write: (input: T) => Promise<unknown>, failure: string) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: write,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.cloudEnvironment(environmentId) }),
    onError: (error) => toast(`${failure}: ${error.message}`, 'danger'),
  })
}

function AddButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return <Button size="sm" active={open} aria-expanded={open} onClick={onClick}>Add</Button>
}

function RemoveButton({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <IconButton size="xs" variant="danger" aria-label={label} title="Remove" disabled={disabled} onClick={onClick}>
      <X size={13} />
    </IconButton>
  )
}

function SecretValue({ placeholder, pending, onSave, children }: {
  placeholder: string
  pending: boolean
  onSave: (value: string) => void
  children?: ReactNode
}) {
  const [value, setValue] = useState('')
  return (
    <div className="flex items-center gap-2">
      <Input
        type="password"
        autoComplete="off"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className="h-8 min-w-0 flex-1 text-[12px]"
      />
      <Button
        size="sm"
        variant="primary"
        disabled={!value || pending}
        onClick={() => {
          onSave(value)
          setValue('')
        }}
      >
        Save
      </Button>
      {children}
    </div>
  )
}

export function HTTPSecretsSection({ workspaceID, detail, secrets, onChange }: {
  workspaceID: string
  detail: CloudEnvironmentDetail
  secrets: EnvironmentHTTPSecret[]
  onChange: (secrets: EnvironmentHTTPSecret[]) => void
}) {
  const [adding, setAdding] = useState(false)
  const [entry, setEntry] = useState({ name: '', host: '', header: 'Authorization', value: '' })
  const host = secretHost(entry.host)
  const store = useStoredValue(
    detail.id,
    ({ id, value }: { id: string; value: string }) => setEnvironmentSecret(workspaceID, detail.id, id, value),
    "Couldn't save the secret",
  )
  const revoke = useStoredValue(
    detail.id,
    (id: string) => revokeEnvironmentSecret(workspaceID, detail.id, id),
    "Couldn't remove the secret",
  )
  const saved = new Set((detail.draft?.http_secrets ?? []).filter((secret) => secret.has_value).map((secret) => secret.id))
  const field = (key: keyof typeof entry, label: string, placeholder: string, type = 'text') => (
    <label className="block min-w-0">
      <span className="mb-1 block text-[11.5px] text-ink-3">{label}</span>
      <Input
        type={type}
        autoComplete="off"
        value={entry[key]}
        placeholder={placeholder}
        onChange={(event) => setEntry({ ...entry, [key]: event.target.value })}
        className="h-8 text-[12px]"
      />
    </label>
  )
  const add = () => {
    const id = crypto.randomUUID()
    store.mutate({ id, value: entry.value }, {
      onSuccess: () => {
        onChange([...secrets, { id, name: entry.name.trim(), host, header: entry.header.trim(), has_value: true }])
        setEntry({ name: '', host: '', header: 'Authorization', value: '' })
        setAdding(false)
      },
    })
  }

  return (
    <Section
      title="HTTP secrets"
      info="Adds a credential header to requests for one host. The value is added outside the sandbox, so the agent and its commands never see it."
      action={<AddButton open={adding} onClick={() => setAdding((value) => !value)} />}
    >
      {secrets.length || adding ? (
        <Card>
          {secrets.map((secret) => {
            const stored = secret.has_value || saved.has(secret.id)
            return (
              <EditRow key={secret.id} label={secret.name} summary={`${stored ? '' : 'Value needed · '}${secret.header} to ${secret.host}`}>
                <SecretValue
                  placeholder={stored ? 'Replace value' : 'Value'}
                  pending={store.isPending}
                  onSave={(value) => store.mutate({ id: secret.id, value })}
                >
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(secret.id, { onSuccess: () => onChange(secrets.filter((item) => item.id !== secret.id)) })}
                  >
                    Remove
                  </Button>
                </SecretValue>
              </EditRow>
            )
          })}
          {adding ? (
            <div className="space-y-2 border-t border-border p-3 first:border-t-0">
              <div className="grid grid-cols-2 gap-2">
                {field('name', 'Name', 'Private registry')}
                {field('host', 'Host', 'npm.example.com')}
                {field('header', 'Header', 'Authorization')}
                {field('value', 'Value', 'Bearer …', 'password')}
              </div>
              <div className="flex items-center gap-2">
                <Hint>{host ? `Sent only to https://${host}` : 'Sent only to the host you name, over HTTPS.'}</Hint>
                <span className="flex-1" />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!entry.name.trim() || !host || !entry.header.trim() || !entry.value || store.isPending}
                  onClick={add}
                >
                  Add secret
                </Button>
              </div>
            </div>
          ) : null}
        </Card>
      ) : null}
    </Section>
  )
}

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

export function VariablesSection({ variables, onChange }: {
  variables: EnvironmentVariable[]
  onChange: (variables: EnvironmentVariable[]) => void
}) {
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const valid = VARIABLE_NAME.test(name) && !variables.some((item) => item.name === name)
  const add = () => {
    onChange([...variables, { name, value }])
    setName('')
    setValue('')
  }

  return (
    <Section
      title="Environment variables"
      info="Readable by every command during setup and in threads. Put credentials in HTTP secrets instead."
      action={<AddButton open={adding} onClick={() => setAdding((open) => !open)} />}
    >
      {variables.length || adding ? (
        <Card>
          {variables.map((variable) => (
            <div key={variable.name} className="flex min-h-11 items-center gap-3 border-t border-border px-3 py-2 first:border-t-0">
              <span className="shrink-0 font-mono text-[12px] text-ink">{variable.name}</span>
              <Input
                aria-label={`Value of ${variable.name}`}
                value={variable.value}
                onChange={(event) => onChange(variables.map((item) => item === variable ? { ...item, value: event.target.value } : item))}
                className="h-8 min-w-0 flex-1 font-mono text-[12px]"
              />
              <RemoveButton label={`Remove ${variable.name}`} onClick={() => onChange(variables.filter((item) => item !== variable))} />
            </div>
          ))}
          {adding ? (
            <div className="flex items-center gap-2 border-t border-border p-3 first:border-t-0">
              <Input
                aria-label="Variable name"
                placeholder="NAME"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="h-8 min-w-28 flex-1 font-mono text-[12px]"
              />
              <Input
                aria-label="Variable value"
                placeholder="Value"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && valid) add()
                }}
                className="h-8 min-w-28 flex-[2] font-mono text-[12px]"
              />
              <Button size="sm" variant="primary" disabled={!valid} onClick={add}>Add</Button>
            </div>
          ) : null}
        </Card>
      ) : null}
    </Section>
  )
}

export function AdvancedSection({ workspaceID, detail, connectionIds, onChange }: {
  workspaceID: string
  detail: CloudEnvironmentDetail
  connectionIds: string[]
  onChange: (connectionIds: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const saveKey = useStoredValue(
    detail.id,
    (key: string) => setEnvironmentTailscaleKey(workspaceID, detail.id, key),
    "Couldn't save the Tailscale key",
  )
  const removeKey = useStoredValue(
    detail.id,
    () => removeEnvironmentTailscaleKey(workspaceID, detail.id),
    "Couldn't remove the Tailscale key",
  )
  const attached = detail.oidc_connections.filter((connection) => connectionIds.includes(connection.id))
  const available = detail.oidc_connections.filter((connection) => !connectionIds.includes(connection.id))

  return (
    <section>
      <DisclosureTrigger label="Advanced" open={open} onClick={() => setOpen((value) => !value)} className="font-medium text-ink!" />
      <Collapse open={open}>
        <Card className="mt-1.5">
          <Row label="OIDC" info="Gives threads short-lived identity tokens for services your admin has approved, in place of stored keys.">
            {available.length ? (
              <Popover
                open={picking}
                onClose={() => setPicking(false)}
                placement="below"
                align="end"
                trigger={
                  <IconButton size="xs" aria-label="Add OIDC connection" aria-haspopup="menu" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
                    <Plus size={14} />
                  </IconButton>
                }
              >
                <div role="menu" aria-label="OIDC connections">
                  {available.map((connection) => (
                    <MenuRow
                      key={connection.id}
                      role="menuitem"
                      onClick={() => {
                        setPicking(false)
                        onChange([...connectionIds, connection.id])
                      }}
                    >
                      {connection.name}
                    </MenuRow>
                  ))}
                </div>
              </Popover>
            ) : attached.length ? null : (
              <span className="text-[12.5px] text-ink-3">No connections available</span>
            )}
          </Row>
          {attached.map((connection) => (
            <div key={connection.id} className="flex min-h-10 items-center gap-3 border-t border-border py-1.5 pr-3 pl-6">
              <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{connection.name}</span>
              <span className="max-w-[50%] truncate text-[12px] text-ink-3" title={connection.audience}>{connection.audience}</span>
              <RemoveButton label={`Remove ${connection.name}`} onClick={() => onChange(connectionIds.filter((id) => id !== connection.id))} />
            </div>
          ))}
          <EditRow
            label="Tailscale VPN"
            info="Joins each thread's sandbox to your tailnet while it runs, so it can reach private services. Use a tagged, ephemeral auth key."
            summary={detail.tailscale_key_set ? 'Key set' : 'Key not set'}
          >
            <SecretValue
              placeholder={detail.tailscale_key_set ? 'Replace auth key' : 'tskey-auth-…'}
              pending={saveKey.isPending}
              onSave={(key) => saveKey.mutate(key)}
            >
              {detail.tailscale_key_set ? (
                <Button size="sm" variant="danger" disabled={removeKey.isPending} onClick={() => removeKey.mutate(undefined)}>Remove</Button>
              ) : null}
            </SecretValue>
          </EditRow>
        </Card>
      </Collapse>
    </section>
  )
}
