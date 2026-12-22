import { Check, CreditCard, KeyRound, LoaderCircle, Lock, ShieldCheck, UserRound, X } from 'lucide-react'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { normalized } from '@/components/session/TranscriptUtils'
import { Button } from '@/components/ui/Button'
import { PaymentCardFace } from '@/components/vault/PaymentCardFace'
import { VaultItemFormFields } from '@/components/vault/VaultItemFormFields'
import { answerSessionInteractiveResponse } from '@/lib/api/sessions'
import type { ACPPermission, SessionEvent } from '@/lib/api/types'
import { createVaultItem, vaultItemsQuery } from '@/lib/api/vault'
import { useCloudSession } from '@/lib/cloudSession'
import { activeCloudWorkspace } from '@/lib/cloudWorkspaceDisplay'
import { keys } from '@/lib/query/keys'
import { initialVaultFormValues, readyVaultItem, type VaultFormValues } from '@/lib/vaultForm'

export function VaultApprovalCard({
  event,
  resolution,
}: {
  event: SessionEvent
  resolution?: ACPPermission
}) {
  const permission = event.permission
  const approval = permission?.vault_approval
  const workspaceID = activeCloudWorkspace(useCloudSession())?.id
  const requestedAt = Date.parse(event.at)
  const queryClient = useQueryClient()
  const { data: card, isPending } = useQuery({
    ...vaultItemsQuery('card', '', workspaceID),
    enabled: Boolean(approval?.item_id),
    select: (items) => items.find((item) =>
      item.id === approval?.item_id &&
      Date.parse(item.updated_at) <= requestedAt &&
      item.card_brand === approval.card_brand &&
      item.card_last4 === approval.card_last4 &&
      item.card_exp_month === approval.card_exp_month &&
      item.card_exp_year === approval.card_exp_year
    ),
  })
  const [localSelection, setLocalSelection] = useState('')
  const [submitting, setSubmitting] = useState('')
  const [error, setError] = useState('')
  if (!permission || !approval) return null

  const selected = localSelection || resolution?.selected_option_id || permission.selected_option_id || ''
  const status = normalized(resolution?.status || permission.status)
  const cancelled = status === 'cancelled'
  const approved = selected === 'approve_once' || selected === 'allow_site'
  const denied = selected === 'deny' || cancelled
  const locked = Boolean(selected) || cancelled || Boolean(submitting)
  const merchant = approval.merchant_origin
  const validSite = merchant?.startsWith('https://') && !merchant.includes('*') && URL.parse(merchant)?.origin === merchant

  const decide = async (optionID: string) => {
    setSubmitting(optionID)
    setError('')
    try {
      await answerSessionInteractiveResponse(event.session_id, {
        request_id: permission.id,
        option_id: optionID,
      })
      setLocalSelection(optionID)
      if (optionID === 'allow_site') void queryClient.invalidateQueries({ queryKey: keys.vaultRoot })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval response failed.')
    } finally {
      setSubmitting('')
    }
  }

  return (
    <div className="min-w-0 rounded-card border border-border bg-surface px-3.5 py-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">Approve payment card autofill</p>
          <p className="mt-0.5 text-[12px] text-ink-2">{approval.label}</p>
        </div>
        {approved ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-ok">
            <Check className="size-3.5" aria-hidden />
            {selected === 'allow_site' ? 'Approved for this site' : 'Approved once'}
          </span>
        ) : denied ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-danger">
            <X className="size-3.5" aria-hidden />
            Denied
          </span>
        ) : null}
      </div>

      <div className="mt-3 flex min-w-0 flex-wrap items-start gap-3">
        <PaymentCardFace card={{ ...approval, cardholder_name: card?.cardholder_name }} className="max-w-[13rem]" />
        <dl className="grid min-w-0 flex-[1_1_13rem] gap-2 rounded-control border border-border bg-bg px-3 py-2 text-[12px]">
          <div>
            <dt className="text-ink-3">Merchant</dt>
            <dd className="font-mono text-ink">{merchant || 'Site unavailable'}</dd>
          </div>
          {approval.checkout_summary?.trim() ? (
            <div>
              <dt className="text-ink-3">Summary</dt>
              <dd className="whitespace-pre-wrap text-ink">{approval.checkout_summary}</dd>
            </div>
          ) : null}
        </dl>
      </div>

      {!approved && !denied ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {permission.options?.map(({ id, name }) => {
            const deny = id === 'deny'
            if (!deny && id !== 'approve_once' && id !== 'allow_site') return null
            const Icon = deny ? X : ShieldCheck
            return (
              <Button
                key={id}
                variant={id === 'approve_once' ? 'primary' : 'soft'}
                className="h-auto min-h-8 max-w-full py-1"
                disabled={locked || (!deny && (!validSite || !card))}
                onClick={() => void decide(id)}
              >
                {submitting === id ? (
                  <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden />
                ) : (
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                )}
                <span className="min-w-0">{name}</span>
              </Button>
            )
          })}
          {validSite && !isPending && !card ? (
            <p className="w-full text-[12px] text-danger">Couldn’t verify this card. Request autofill again.</p>
          ) : null}
        </div>
      ) : null}

      {error ? <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p> : null}
    </div>
  )
}

export function VaultRequestCard({
  event,
  resolution,
}: {
  event: SessionEvent
  resolution?: ACPPermission
}) {
  const permission = event.permission
  const req = permission?.vault_request
  const [localSelection, setLocalSelection] = useState('')
  if (!permission || !req) return null

  const kind = req.kind === 'card' || req.kind === 'identity' ? req.kind : 'login'
  const selected = localSelection || resolution?.selected_option_id || permission.selected_option_id || ''
  const status = normalized(resolution?.status || permission.status)
  const saved = selected.startsWith('saved:')
  const cancelled = status === 'cancelled' || selected === 'deny'
  const Icon = kind === 'card' ? CreditCard : kind === 'identity' ? UserRound : KeyRound
  const kindLabel = kind === 'card' ? 'payment card' : kind === 'identity' ? 'identity' : 'login'

  return (
    <div className="rounded-card border border-border bg-surface px-3.5 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-border bg-bg text-ink-2">
            <Icon className="size-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">
              {req.label ? `Save ${req.label} to Vault` : `Save ${kindLabel} to personal Vault`}
            </p>
            <p className="mt-0.5 flex items-center gap-1 text-[11.5px] text-ink-3">
              <Lock className="size-3 shrink-0" aria-hidden />
              <span>Encrypted and saved directly to your Vault.</span>
            </p>
          </div>
        </div>
        {saved ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-ok">
            <Check className="size-3.5" aria-hidden />
            Saved to Vault
          </span>
        ) : cancelled ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-ink-3">
            <X className="size-3.5" aria-hidden />
            Cancelled
          </span>
        ) : null}
      </div>

      {!saved && !cancelled ? (
        <VaultRequestForm
          key={permission.id}
          kind={kind}
          request={req}
          answer={async (optionID) => {
            await answerSessionInteractiveResponse(event.session_id, {
              request_id: permission.id,
              option_id: optionID,
            })
            setLocalSelection(optionID)
          }}
        />
      ) : null}
    </div>
  )
}

function VaultRequestForm({ kind, request, answer }: {
  kind: 'card' | 'identity' | 'login'
  request: NonNullable<ACPPermission['vault_request']>
  answer: (optionID: string) => Promise<void>
}) {
  const queryClient = useQueryClient()
  const workspaceID = activeCloudWorkspace(useCloudSession())?.id
  const [draft, setDraft] = useState<{ values: VaultFormValues } | { savedID: string }>(() => ({
    values: initialVaultFormValues({ label: request.label, domain: request.domain }),
  }))
  const [submitting, setSubmitting] = useState<'save' | 'cancel' | ''>('')
  const [error, setError] = useState('')
  const input = 'values' in draft ? readyVaultItem(kind, draft.values, false) : undefined
  const canSubmit = 'savedID' in draft || Boolean(input)

  const submit = async (action: 'save' | 'cancel') => {
    if (submitting) return
    setSubmitting(action)
    setError('')
    try {
      if (action === 'cancel') {
        await answer('deny')
        return
      }
      let savedID = 'savedID' in draft ? draft.savedID : ''
      if (input) {
        const item = await createVaultItem(input, workspaceID)
        savedID = item.id
        setDraft({ savedID })
        void queryClient.invalidateQueries({ queryKey: keys.vaultRoot })
      }
      if (savedID) await answer(`saved:${savedID}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete the Vault request.')
    } finally {
      setSubmitting('')
    }
  }

  return (
    <form onSubmit={(event) => {
      event.preventDefault()
      void submit('save')
    }} className="mt-3 space-y-3">
      {request.reason ? <p className="text-[13px] text-ink-2 [overflow-wrap:anywhere]">{request.reason}</p> : null}
      {'values' in draft ? (
        <VaultItemFormFields
          kind={kind}
          values={draft.values}
          disabled={Boolean(submitting)}
          onChange={(patch) => setDraft({ values: { ...draft.values, ...patch } })}
        />
      ) : (
        <p className="text-[13px] text-ink-2">Saved to Vault. Finish to share this entry with the agent.</p>
      )}
      <div className="flex items-center gap-2 pt-1">
        <Button type="submit" variant="primary" disabled={Boolean(submitting) || !canSubmit}>
          {submitting === 'save' ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Lock className="size-3.5" aria-hidden />
          )}
          {'savedID' in draft ? 'Finish' : 'Save to Vault'}
        </Button>
        <Button variant="soft" disabled={Boolean(submitting)} onClick={() => void submit('cancel')}>
          {'savedID' in draft ? 'Cancel request' : 'Cancel'}
        </Button>
      </div>
      {error ? <p role="alert" className="text-[12px] text-danger">{error}</p> : null}
    </form>
  )
}
