import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { FolderGit2, LoaderCircle, Plus, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { MenuRow, MenuSearch, Popover } from '@/components/ui/Popover'
import { useToast } from '@/components/ui/toast'
import { cloudGitHubReposQuery, useCloudGitHubOAuth, useCloudGitHubStatus, withGitHubPluginSearch } from '@/lib/api/cloudGitHub'
import type { CloudGitRepoSpec } from '@/lib/api/cloudThreadRepos'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'

interface PickerProps {
  value: CloudGitRepoSpec[]
  includePersonal: boolean
  disabled?: boolean
}

const sameRepo = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()
const shortName = (repo: string) => repo.split('/').at(-1) ?? repo

function RepoName({ repo }: { repo: string }) {
  const [owner, name] = repo.split('/')
  return name ? <><span className="text-ink-3">{owner}/</span>{name}</> : owner
}

// The repositories a thread in the Default environment starts with.
export function ThreadRepoPicker({ value, includePersonal, disabled, placement, onChange }: PickerProps & {
  placement?: 'above' | 'below'
  onChange: (repos: CloudGitRepoSpec[]) => void
}) {
  const [open, setOpen] = useState(false)
  const showing = open && !disabled
  const names = value.map(({ repo }) => repo)
  return (
    <Popover
      open={showing}
      onClose={() => setOpen(false)}
      placement={placement}
      trigger={
        <button
          type="button"
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={showing}
          aria-label={names.length ? `Repositories: ${names.join(', ')}` : 'Add repositories'}
          title={names.join(', ') || undefined}
          onClick={() => setOpen((current) => !current)}
          className={`inline-flex h-7 max-w-[15rem] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-[background-color,color,scale] duration-150 hover:bg-surface-2 hover:text-ink active:scale-[0.96] disabled:cursor-default disabled:opacity-50 ${names.length ? 'text-ink-2' : 'text-ink-3'}`}
        >
          <FolderGit2 size={13} className="shrink-0" />
          <span className="truncate">{names.slice(0, 2).map(shortName).join(', ') || 'Repository'}</span>
          {names.length > 2 ? <span className="shrink-0 text-ink-3 tabular-nums">+{names.length - 2}</span> : null}
        </button>
      }
    >
      <div role="menu" aria-label="Repositories" className="w-[min(300px,calc(100vw-32px))]">
        <RepositoryChoices
          value={value}
          includePersonal={includePersonal}
          onPick={(repo) => onChange(
            names.some((name) => sameRepo(name, repo)) ? value.filter((item) => !sameRepo(item.repo, repo)) : [...value, { repo }],
          )}
          onDone={() => setOpen(false)}
        />
      </div>
    </Popover>
  )
}

// An environment's repositories, or a thread's: each added once, then removed by its row.
export function AddGitHubRepository({ value, includePersonal, disabled, onSelect }: PickerProps & {
  onSelect: (repo: CloudGitRepoSpec) => void
}) {
  const [open, setOpen] = useState(false)
  const showing = open && !disabled
  return (
    <Popover
      open={showing}
      onClose={() => setOpen(false)}
      placement="below"
      align="end"
      trigger={
        <Button variant="ghost" size="sm" disabled={disabled} aria-haspopup="menu" aria-expanded={showing} onClick={() => setOpen((current) => !current)}>
          <Plus size={13} />
          Add repository
        </Button>
      }
    >
      <div role="menu" aria-label="Add repository" className="w-[min(300px,calc(100vw-32px))]">
        <RepositoryChoices
          value={value}
          includePersonal={includePersonal}
          hideSelected
          onPick={(repo) => {
            onSelect({ repo })
            setOpen(false)
          }}
          onDone={() => setOpen(false)}
        />
      </div>
    </Popover>
  )
}

export function RepositoryRows({ value, onChange }: {
  value: CloudGitRepoSpec[]
  onChange: (repos: CloudGitRepoSpec[]) => void
}) {
  return value.map((item) => (
    <div key={item.repo} className="group/repo flex min-h-10 items-center gap-2.5 border-t border-border py-1 pr-1.5 pl-3 first:border-t-0">
      <FolderGit2 size={13} className="shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1 truncate text-[13px] text-ink" title={item.repo}><RepoName repo={item.repo} /></span>
      <button
        type="button"
        aria-label={`Remove ${item.repo}`}
        onClick={() => onChange(value.filter((repo) => repo !== item))}
        className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-control text-ink-3 opacity-0 transition-[background-color,color,opacity] duration-150 hover:bg-ink/[0.06] hover:text-ink focus-visible:opacity-100 group-hover/repo:opacity-100 max-sm:opacity-100"
      >
        <X size={13} />
      </button>
    </div>
  ))
}

// Mounted only while its menu is open, so each opening starts from a fresh
// search with the current selection listed first.
function RepositoryChoices({ value, includePersonal, hideSelected, onPick, onDone }: {
  value: CloudGitRepoSpec[]
  includePersonal: boolean
  hideSelected?: boolean
  onPick: (repo: string) => void
  onDone: () => void
}) {
  const [search, setSearch] = useState('')
  const [first] = useState(() => new Set(value.map(({ repo }) => repo.toLowerCase())))
  const navigate = useNavigate()
  const toast = useToast()
  const isViewer = useIsCloudViewer()
  const queryClient = useQueryClient()
  const oauth = useCloudGitHubOAuth({
    onStarted: () => toast('Finish GitHub sign-in in your browser'),
    onError: (err) => toast(err.message || 'Could not start GitHub sign-in', 'danger'),
  })
  const status = useCloudGitHubStatus()
  const repos = useQuery({
    ...cloudGitHubReposQuery('', includePersonal),
    enabled: Boolean(status.data?.configured),
    refetchInterval: oauth.polling ? 2_000 : false,
  })

  useEffect(() => {
    if (oauth.polling && repos.data?.user_linked) {
      oauth.stopPolling()
      void queryClient.invalidateQueries({ queryKey: keys.cloudGitHubRoot })
    }
  }, [oauth, queryClient, repos.data?.user_linked])

  if (status.isPending || (status.data?.configured && repos.isPending)) {
    return (
      <p className="flex h-7 items-center gap-2 px-2.5 text-[12.5px] text-ink-3">
        <LoaderCircle size={13} className="animate-spin" />
        Loading repositories…
      </p>
    )
  }
  if (status.isError || repos.isError) {
    return (
      <div className="flex items-center gap-2 py-0.5 pr-1 pl-2.5 text-[12.5px]">
        <p className="min-w-0 flex-1 text-danger">Couldn’t load repositories.</p>
        <Button variant="ghost" size="sm" onClick={() => void (status.isError ? status.refetch() : repos.refetch())}>Retry</Button>
      </div>
    )
  }
  if (!status.data?.configured || repos.data?.connect_required) {
    const connect = repos.data?.connect_required && !isViewer
    return (
      <div className="space-y-2 px-2.5 py-1.5 text-[12.5px] text-ink-2">
        <p>{status.data?.configured ? 'Connect GitHub to add repositories.' : 'GitHub is not set up in this workspace.'}</p>
        {connect ? (
          <Button variant="primary" size="sm" disabled={oauth.isPending || oauth.polling} onClick={() => oauth.mutate(undefined)}>
            {oauth.polling ? 'Waiting for GitHub…' : 'Connect GitHub'}
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() => {
              onDone()
              void navigate({ to: '.', search: withGitHubPluginSearch })
            }}
          >
            Open Plugins
          </Button>
        )}
      </div>
    )
  }

  const selected = new Set(value.map(({ repo }) => repo.toLowerCase()))
  const filter = search.trim().toLowerCase()
  const matches = (repos.data?.repos ?? [])
    .filter(({ full_name }) => full_name.toLowerCase().includes(filter) && !(hideSelected && selected.has(full_name.toLowerCase())))
    .sort((left, right) => Number(first.has(right.full_name.toLowerCase())) - Number(first.has(left.full_name.toLowerCase())))
  return (
    <>
      <MenuSearch label="Search repositories" value={search} onChange={setSearch} />
      <div className="max-h-[232px] overflow-y-auto">
        {matches.map(({ full_name }) => (
          <MenuRow
            key={full_name}
            role={hideSelected ? 'menuitem' : 'menuitemcheckbox'}
            selected={selected.has(full_name.toLowerCase())}
            onClick={() => onPick(full_name)}
          >
            <RepoName repo={full_name} />
          </MenuRow>
        ))}
        {matches.length ? null : (
          <p className="flex h-7 items-center px-2.5 text-[12.5px] text-ink-3">{filter ? 'No matching repositories' : 'No repositories to add'}</p>
        )}
      </div>
    </>
  )
}
