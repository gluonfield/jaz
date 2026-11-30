import { useState } from 'react'
import { Card, EditRow, Hint, Section, TextArea } from '@/components/environments/EnvironmentParts'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import type { EgressCeiling, EnvironmentDraft, EnvironmentEgress, EnvironmentTest } from '@/lib/api/cloudEnvironments'
import { internetLevel, parseDomains } from '@/lib/cloudEnvironments'

function firstLine(text: string): string {
  return text.trim().split('\n', 1)[0] || 'Not set'
}

const TEST_LABEL = { running: 'Testing in a sandbox…', passed: 'Test passed', failed: 'Test failed' }

export function ScriptsSection({ draft, test, onChange, onAllowDomain }: {
  draft: Pick<EnvironmentDraft, 'install_script' | 'start_skill'>
  test?: EnvironmentTest
  onChange: (patch: Partial<EnvironmentDraft>) => void
  onAllowDomain: (domain: string) => void
}) {
  return (
    <Section title="Scripts">
      <Card>
        <EditRow
          label="Install script"
          info="Runs once when the environment is published. What it installs is saved, so threads start with it already in place."
          summary={firstLine(draft.install_script)}
        >
          <TextArea
            mono
            aria-label="Install script"
            rows={6}
            value={draft.install_script}
            placeholder="npm ci"
            onChange={(event) => onChange({ install_script: event.target.value })}
          />
        </EditRow>
        <EditRow
          label="Start skill"
          info="Instructions the agent reads at the start of every thread in this environment."
          summary={firstLine(draft.start_skill)}
        >
          <TextArea
            aria-label="Start skill"
            rows={6}
            value={draft.start_skill}
            placeholder="How to run, test and check this project"
            onChange={(event) => onChange({ start_skill: event.target.value })}
          />
        </EditRow>
      </Card>
      {test ? (
        <div className="mt-2 space-y-1.5">
          <p className={`text-[12.5px] ${test.status === 'failed' ? 'text-danger' : 'text-ink-2'}`}>
            {TEST_LABEL[test.status]}
            {test.stale ? <span className="text-ink-3"> · before your latest changes</span> : null}
          </p>
          {test.log ? (
            <pre className="max-h-48 overflow-auto rounded-control bg-ink/[0.04] px-3 py-2 font-mono text-[11.5px] leading-5 whitespace-pre-wrap text-ink-2">{test.log}</pre>
          ) : null}
          {test.blocked_domains?.map((domain) => (
            <div key={domain} className="flex items-center gap-2 text-[12.5px] text-ink-2">
              <span className="min-w-0 flex-1 truncate">Blocked: {domain}</span>
              <Button size="sm" onClick={() => onAllowDomain(domain)}>Allow</Button>
            </div>
          ))}
        </div>
      ) : null}
    </Section>
  )
}

const CEILING_NOTE: Record<EgressCeiling, string> = {
  no_internet: 'Your workspace blocks internet access for Cloud threads.',
  allowlist: 'Your workspace limits Cloud threads to allowed domains.',
  full: '',
}

const OFFERED: Record<EgressCeiling, number> = { no_internet: 1, allowlist: 2, full: 3 }

const INTERNET = [
  { value: 'none', label: 'None', description: 'No internet, apart from the domains you allow' },
  { value: 'trusted', label: 'Trusted', description: 'Package registries only' },
  { value: 'full', label: 'Full', description: 'Any website' },
]

// The workspace's ceiling caps what an environment can open: levels above it
// are not offered, and an untouched draft keeps its value.
export function InternetAccessSection({ egress, ceiling, packageDomains, onChange }: {
  egress: EnvironmentEgress
  ceiling: EgressCeiling
  packageDomains: string[]
  onChange: (egress: EnvironmentEgress) => void
}) {
  const options = INTERNET.slice(0, OFFERED[ceiling])
  const level = internetLevel(egress, ceiling)
  const domains = egress.additional_allowed_domains
  return (
    <Section
      title="Internet access"
      info={level === 'trusted' ? packageDomains.join(', ') : undefined}
      action={
        <Select
          aria-label="Internet access"
          value={level}
          options={options}
          onChange={(next) => onChange({ ...egress, all: next === 'full', package_manager_domains: next !== 'none' })}
        />
      }
    >
      {level === 'full' ? null : (
        <Card>
          <EditRow
            label="Allowed domains"
            summary={domains.length > 1 ? `${domains.length} domains` : domains[0] ?? 'None'}
          >
            <DomainsField
              key={domains.join(' ')}
              domains={domains}
              disabled={ceiling === 'no_internet'}
              onChange={(additional_allowed_domains) => onChange({ ...egress, additional_allowed_domains })}
            />
          </EditRow>
        </Card>
      )}
      {CEILING_NOTE[ceiling] ? <div className="mt-1.5"><Hint>{CEILING_NOTE[ceiling]}</Hint></div> : null}
    </Section>
  )
}

// Typed freely and read as domains on blur; the field remounts on the result.
function DomainsField({ domains, disabled, onChange }: {
  domains: string[]
  disabled: boolean
  onChange: (domains: string[]) => void
}) {
  const [text, setText] = useState(domains.join('\n'))
  return (
    <>
      <TextArea
        mono
        aria-label="Allowed domains"
        rows={3}
        value={text}
        disabled={disabled}
        placeholder="api.example.com"
        onChange={(event) => setText(event.target.value)}
        onBlur={() => onChange(parseDomains(text))}
      />
      <Hint>One per line. Use *.example.com to include subdomains.</Hint>
    </>
  )
}
