import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, Sparkles } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AgentAvatar } from '@/components/acp/AgentAvatar'
import { BotIcon } from '@/components/bots/BotAvatar'
import { PluginImage } from '@/components/settings/PluginVisuals'
import { botsQuery } from '@/lib/api/bots'
import { pluginQuery, pluginSettingsSearch } from '@/lib/api/plugins'
import { botAvatars, botIdFromTarget } from '@/lib/bots'
import { layoutRect, layoutViewport } from '@/lib/dom/zoom'
import { sessionQuery } from '@/lib/api/sessions'
import { skillsQuery } from '@/lib/api/skills'
import { decodeMentions, type Mention } from './mentionCodec'
import { pluginIdFromTarget } from './pluginMentions'

const PILL_CLASS = 'rounded-[4px] bg-primary-soft px-1 py-px text-primary-strong'
const THREAD_PILL_CLASS =
  'inline-flex max-w-full cursor-pointer items-center gap-1 rounded-[5px] bg-primary-soft px-1.5 py-px align-baseline text-primary-strong transition-colors hover:bg-primary/20'
const SESSION_ID_RE = /^(?:\d{8}T\d{6}-[a-f0-9]{8}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i

export function MentionPill({ mention }: { mention: Mention }) {
  if (mention.sigil === '$') return <SkillMentionPill mention={mention} />
  const botId = botIdFromTarget(mention.target)
  if (botId) return <BotMentionPill botId={botId} name={mention.name} />
  const pluginId = pluginIdFromTarget(mention.target)
  if (pluginId) return <PluginMentionPill pluginId={pluginId} name={mention.name} />
  if (mention.sigil === '@' && SESSION_ID_RE.test(mention.target)) {
    return <ThreadMentionPill mention={mention} />
  }
  return (
    <span title={mention.target} className={PILL_CLASS}>
      {mention.name}
    </span>
  )
}

function SkillMentionPill({ mention }: { mention: Mention }) {
  const [open, setOpen] = useState(false)
  const { data: skills } = useQuery(skillsQuery())
  const description = skills?.find((s) => s.name === mention.name)?.description
  const triggerRef = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={mention.target}
        onClick={() => setOpen((v) => !v)}
        className={`${PILL_CLASS} cursor-pointer transition-colors hover:bg-primary/20`}
      >
        {mention.sigil}
        {mention.name}
      </button>
      <MentionPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
      >
        <div className="flex items-start gap-1.5">
          <Sparkles size={13} className="mt-0.5 shrink-0 text-primary" />
          <span className="min-w-0 break-words text-[13px] font-medium text-ink">{mention.name}</span>
        </div>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">
          {description || 'No description available for this skill.'}
        </p>
      </MentionPopover>
    </>
  )
}

function BotMentionPill({ botId, name }: { botId: string; name: string }) {
  const bots = useQuery(botsQuery).data ?? []
  const bot = bots.find((item) => item.id === botId)
  return (
    <Link to="/bots/$botId" params={{ botId }} title={bot?.name ?? name} className={THREAD_PILL_CLASS}>
      {bot ? <BotIcon avatars={botAvatars(bot, bots)} size={14} /> : null}
      <span className="min-w-0 truncate">{bot?.name ?? name}</span>
    </Link>
  )
}

function PluginMentionPill({ pluginId, name }: { pluginId: string; name: string }) {
  const plugin = useQuery(pluginQuery(pluginId)).data
  return (
    <Link to="." search={pluginSettingsSearch(pluginId)} title={plugin?.description} className={THREAD_PILL_CLASS}>
      {plugin ? <PluginImage plugin={plugin} className="size-3.5 rounded-[3px]" /> : null}
      <span className="min-w-0 truncate">{plugin?.display_name ?? name}</span>
    </Link>
  )
}

function ThreadMentionPill({ mention }: { mention: Mention }) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const session = useQuery(sessionQuery(mention.target))
  const fallbackTitle = mention.name.startsWith('thread/') ? 'Thread' : mention.name
  const title = session.data?.title || fallbackTitle
  const agent = session.data?.runtime_ref?.agent
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={mention.target}
        onClick={() => setOpen((v) => !v)}
        className={THREAD_PILL_CLASS}
      >
        <AgentAvatar agent={agent} size={13} className="text-primary-strong" />
        <span className="min-w-0 truncate">{title}</span>
      </button>
      <MentionPopover open={open} onClose={() => setOpen(false)} anchorRef={triggerRef}>
        <div className="flex items-start gap-2">
          <AgentAvatar agent={agent} size={16} className="mt-0.5" />
          <span className="min-w-0 break-words text-[13px] font-medium text-ink">{title}</span>
        </div>
        {session.isError ? (
          <p className="mt-2 text-[12px] leading-relaxed text-ink-2">Thread details unavailable.</p>
        ) : null}
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            navigate({ to: '/sessions/$sessionId', params: { sessionId: mention.target } })
          }}
          className="mt-2 -ml-1 inline-flex min-h-8 items-center gap-1 rounded-[6px] px-1 text-[12px] font-medium text-primary transition-[color,transform] duration-150 hover:text-primary-strong active:scale-[0.96]"
        >
          <span>Open thread</span>
          <ArrowRight size={12} className="shrink-0" />
        </button>
      </MentionPopover>
    </>
  )
}

const POPOVER_WIDTH = 300
const VIEWPORT_MARGIN = 8
const ANCHOR_GAP = 8

type PopoverPos = { left: number; top?: number; bottom?: number; below: boolean }

function MentionPopover({
  open,
  onClose,
  anchorRef,
  children,
}: {
  open: boolean
  onClose: () => void
  anchorRef: RefObject<HTMLButtonElement | null>
  children: ReactNode
}) {
  const reduce = useReducedMotion()
  const panelRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<PopoverPos | null>(null)

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const anchor = anchorRef.current
      if (!anchor) return
      const rect = layoutRect(anchor)
      const vp = layoutViewport()
      const left = Math.min(
        Math.max(rect.left + rect.width / 2 - POPOVER_WIDTH / 2, VIEWPORT_MARGIN),
        vp.width - POPOVER_WIDTH - VIEWPORT_MARGIN,
      )
      const below = rect.top < 220
      setPos(
        below
          ? { left, top: rect.bottom + ANCHOR_GAP, below }
          : { left, bottom: vp.height - rect.top + ANCHOR_GAP, below },
      )
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, anchorRef])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (anchorRef.current?.contains(target) || panelRef.current?.contains(target)) return
      onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onClose, anchorRef])

  return createPortal(
    <AnimatePresence>
      {open && pos ? (
        <motion.div
          ref={panelRef}
          data-escape-surface=""
          initial={{ opacity: 0, y: reduce ? 0 : pos.below ? -6 : 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: reduce ? 0 : pos.below ? -6 : 6 }}
          transition={{ duration: 0.14, ease: 'easeOut' }}
          style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width: POPOVER_WIDTH }}
          className="fixed z-tooltip rounded-card bg-surface p-3.5 shadow-raised ring-1 ring-border/70"
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  )
}

// MentionText renders compact plain-text surfaces with mentions decoded into
// pills; full chat messages use the Markdown renderer.
export function MentionText({ text }: { text: string }) {
  const segments = decodeMentions(text)
  if (segments.length === 1 && !segments[0].mention) return <>{text}</>
  return (
    <>
      {segments.map((segment, index) =>
        segment.mention ? (
          <MentionPill key={index} mention={segment.mention} />
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  )
}
