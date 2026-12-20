import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { FolderGit2, LoaderCircle, Plus, X } from 'lucide-react'
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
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

const repoKey = (repo: string) => repo.toLowerCase()
const shortName = (repo: string) => repo.split('/').at(-1) ?? repo

function RepoName({ repo }: { repo: string }) {
  const [owner, name] = repo.split('/')
  return name ? <><span className="text-ink-3">{owner}/</span>{name}</> : owner
}

type TriggerProps = Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled' | 'aria-haspopup' | 'aria-expanded' | 'onClick'>

// `once` adds a single repository and closes: chosen ones leave the list.
// Without it the list stays open as a checklist of the whole selection.
function RepositoryMenu({ label, value, includePersonal, disabled, once, placement, align, trigger, onPick }: PickerProps & {
  label: string
  once?: boolean
  placement?: 'above' | 'below'
  align?: 'start' | 'end'
  trigger: (props: TriggerProps) => ReactNode
  onPick: (repo: CloudGitRepoSpec, selected: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const showing = open && !disabled
  return (
    <Popover
      open={showing}
      onClose={() => setOpen(false)}
      placement={placement}
      align={align}
      trigger={trigger({ disabled, 'aria-haspopup': 'menu', 'aria-expanded': showing, onClick: () => setOpen((current) => !current) })}
    >
      <div role="menu" aria-label={label} className="w-[min(300px,calc(100vw-32px))]">
        <RepositoryChoices
          value={value}
          includePersonal={includePersonal}
          once={once}
          onPick={(repo, selected) => {
            onPick(repo, selected)
            if (once) setOpen(false)
          }}
          onDone={() => setOpen(false)}
        />
      </div>
    </Popover>
  )
}

// The repositories a thread in the Default environment starts with.
export function ThreadRepoPicker({ value, onChange, ...menu }: PickerProps & {
  placement?: 'above' | 'below'
  onChange: (repos: CloudGitRepoSpec[]) => void
}) {
  const names = value.map(({ repo }) => repo)
  return (
    <RepositoryMenu
      {...menu}
      label="Repositories"
      value={value}
      onPick={(picked, selected) => onChange(selected
        ? value.filter((item) => repoKey(item.repo) !== repoKey(picked.repo))
        : [...value, picked])}
      trigger={(props) => (
        <button
          type="button"
          {...props}
          aria-label={names.length ? `Repositories: ${names.join(', ')}` : 'Add repositories'}
          title={names.join(', ') || undefined}
          className={`inline-flex h-7 max-w-[15rem] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-[background-color,color,scale] duration-150 hover:bg-surface-2 hover:text-ink active:scale-[0.96] disabled:cursor-default disabled:opacity-50 ${names.length ? 'text-ink-2' : 'text-ink-3'}`}
        >
          <FolderGit2 size={13} className="shrink-0" />
          <span className="truncate">{names.slice(0, 2).map(shortName).join(', ') || 'Repository'}</span>
          {names.length > 2 ? <span className="shrink-0 text-ink-3 tabular-nums">+{names.length - 2}</span> : null}
        </button>
      )}
    />
  )
}

// An environment's repositories, or a thread's: each added once, then removed by its row.
export function AddGitHubRepository({ onSelect, ...menu }: PickerProps & {
  onSelect: (repo: CloudGitRepoSpec) => void
}) {
  return (
    <RepositoryMenu
      {...menu}
      label="Add repository"
      once
      placement="below"
      align="end"
      onPick={onSelect}
      trigger={(props) => (
        <Button variant="ghost" size="sm" {...props}>
          <Plus size={13} />
          Add repository
        </Button>
      )}
    />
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
function RepositoryChoices({ value, includePersonal, once, onPick, onDone }: {
  value: CloudGitRepoSpec[]
  includePersonal: boolean
  once?: boolean
  onPick: (repo: CloudGitRepoSpec, selected: boolean) => void
  onDone: () => void
}) {
  const [search, setSearch] = useState('')
  const [first] = useState(() => new Set(value.map(({ repo }) => repoKey(repo))))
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

  const selected = new Set(value.map(({ repo }) => repoKey(repo)))
  const filter = search.trim().toLowerCase()
  const matches = (repos.data?.repos ?? [])
    .filter(({ full_name }) => repoKey(full_name).includes(filter) && !(once && selected.has(repoKey(full_name))))
    .sort((left, right) => Number(first.has(repoKey(right.full_name))) - Number(first.has(repoKey(left.full_name))))
  return (
    <>
      <MenuSearch label="Search repositories" value={search} onChange={setSearch} />
      <div className="max-h-[232px] overflow-y-auto">
        {matches.map(({ full_name, repo_id }) => (
          <MenuRow
            key={full_name}
            role={once ? 'menuitem' : 'menuitemcheckbox'}
            selected={selected.has(repoKey(full_name))}
            onClick={() => onPick({ repo: full_name, repo_id }, selected.has(repoKey(full_name)))}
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
