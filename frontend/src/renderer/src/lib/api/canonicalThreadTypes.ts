// Generated from canonical-thread-api.openapi.yaml at revision 923d841.

export type Sequence = number

export type Error = {
  error: string
  code?: string
}

export type Discovery = {
  mode: "local" | "cloud"
  capabilities: Capabilities
}

export type Capabilities = {
  pagination?: boolean
  sse_resume?: boolean
  create_with_initial_message?: boolean
  queue_mutations?: boolean
  git_diff?: boolean
  push?: boolean
  voice?: boolean
  environments?: boolean
  memory?: boolean
  [key: string]: boolean | undefined
}

export type Thread = {
  id: string
  title?: string
  status: string
  visibility?: "private" | "space"
  runtime_ref?: RuntimeRef
  model?: string
  model_profile_id?: string
  reasoning_effort?: string
  owner_user_id?: string
  source_type?: string
  source_id?: string
  space_id?: string | null
  run_id?: string
  environment_id?: string
  opening_turn_id?: string
  latest_event_seq?: Sequence
  created_at: string
  updated_at: string
}

export type RuntimeRef = {
  type?: string
  agent?: string
  cwd?: string
}

export type CreateThread = {
  title?: string
  space_id?: string | null
  model_profile_id?: string
  model?: string
  reasoning_effort?: string
  source_type?: string
  source_id?: string
  executor_target?: string
  machine_id?: string
  environment_id?: string | null
  git_repos?: Array<RepoAttachment>
  initial_message?: InitialMessage
  idempotency_key?: string
  client_message_id?: string
}

export type RepoAttachment = {
  repo: string
  base_branch?: string
  branch?: string
  mount_dir?: string
}

export type Image = {
  url?: string
  media_type?: string
  base64?: string
  detail?: string
  path?: string
  omitted_base64?: boolean
  base64_bytes?: number
}

export type InitialMessage = {
  text: string
  images?: Array<Image>
  require_sandbox?: boolean
} | {
  text?: string
  images: Array<Image>
  require_sandbox?: boolean
}

export type SubmitTurn = {
  text?: string
  client_request_id?: string
  require_sandbox?: boolean
  executor_target?: string
  machine_id?: string
  images?: Array<Image>
  uploads?: Array<{
    path: string
    name?: string
  }>
}

export type History = {
  session: Session
  messages: Array<Message>
  events: Array<SessionEvent>
  has_earlier: boolean
  oldest_seq: Sequence
  server_head: Sequence
  replay_cursor: Sequence
  last_seq: Sequence
  latest_event_seq: Sequence
  history_revision: Sequence
  acp_state: string
  acp_assistant?: string
  acp_error?: string
}

export type Session = {
  id: string
  slug: string
  title?: string
  status: string
  runtime: string
  runtime_ref?: RuntimeRef
  model_provider?: string
  model?: string
  reasoning_effort?: string
  source_type?: string
  source_id?: string
  owner_user_id?: string
  space_id?: string
  visibility?: string
  run_id?: string
  backend: "local" | "cloud"
  pinned?: boolean
  archived?: boolean
  unread?: boolean
  personal_sources_enabled?: boolean
  created_at: string
  updated_at: string
  last_attention_at?: string
  completed_at?: string
}

export type Message = {
  seq: Sequence
  client_message_id?: string
  role: string
  from_user?: boolean
  actor_user_id?: string
  actor_display_name?: string
  actor_email?: string
  content: string
  created_at: string
  blocks?: Array<MessageBlock>
}

export type MessageBlock = {
  type: string
  text?: string
  image?: Image
  path?: string
  name?: string
  content_type?: string
  size?: number
  citations?: Array<Citation>
}

export type Citation = {
  type?: string
  url?: string
  title?: string
  cited_text?: string
}

export type SessionEvent = {
  seq: Sequence
  session_id: string
  type: string
  at: string
  agent?: string
  model?: string
  projection_key?: string
  projection_op?: "append" | "replace"
  content?: string
  acp?: ACPEvent
  artifact?: {
    [key: string]: unknown
  }
  room_message?: {
    [key: string]: unknown
  }
}

export type ACPEvent = {
  id: string
  slug: string
  session_id: string
  agent?: string
  model?: string
  state?: string
  assistant?: string
  thought?: string
  text_run_id?: string
  error?: string
  last_event_at?: string
  last_tool_at?: string
  images?: Array<Image>
  citations?: Array<Citation>
  tool_calls?: Array<ToolCall>
}

export type ToolCall = {
  id: string
  title?: string
  status?: string
  kind?: string
  tool_name?: string
  raw_input?: {
    [key: string]: unknown
  }
  raw_output?: unknown
  started_at?: string
  updated_at?: string
  runtime?: {
    [key: string]: unknown
  }
  content?: Array<{
    [key: string]: unknown
  }>
  locations?: Array<{
    path: string
    line?: number
  }>
}

export type Turn = {
  id: string
  thread_id: string
  actor_user_id: string
  client_request_id: string
  status: string
  turn_epoch: Sequence
  created_at: string
}

export type QueuedTurn = Turn & {
  message: {
    text?: string
    attachments?: Array<{
      [key: string]: unknown
    }>
    images?: Array<Image>
    require_sandbox?: boolean
  }
}

export type QueueMutation = {
  op: "edit"
  id: string
  message: {
    text: string
  }
} | {
  op: "delete" | "steer"
  id: string
} | {
  op: "reorder"
  ids: Array<string>
}

export type RepoStatus = {
  git: boolean
  attached?: boolean
  repo?: string
  owner?: string
  branch?: string
  default_branch?: string
  head?: string
  dirty?: boolean
  web_url?: string
  repos?: Array<RepoAttachment>
}

export type RepoChangeSummary = {
  base?: string
  base_kind?: string
  total_added: number
  total_deleted: number
  files: Array<{
    path: string
    old_path?: string
    status: string
    added: number
    deleted: number
    binary?: boolean
  }>
}

export type RepoFilePatch = {
  path: string
  patch: string
  binary?: boolean
  truncated?: boolean
  available?: boolean
}

export type InstallationID = string

export type PushInstallation = {
  installation_id: InstallationID
  token: string
  environment: "development" | "production"
}

export type Queue = {
  queue: Array<QueuedTurn>
}

export type TurnSubmission = {
  turn: Turn
  replayed: boolean
  queued: boolean
}
