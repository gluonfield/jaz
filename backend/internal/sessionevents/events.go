package sessionevents

import "github.com/gluonfield/jaz/protocol"

type (
	VoiceMessage           = protocol.VoiceMessage
	Event                  = protocol.Event
	MessageReactions       = protocol.MessageReactions
	SideChatEvent          = protocol.SideChatEvent
	ProviderSubagentEvent  = protocol.ProviderSubagentEvent
	ProviderSubagentStatus = protocol.ProviderSubagentStatus
	ArtifactEvent          = protocol.ArtifactEvent
	MCPAppEvent            = protocol.MCPAppEvent
	LoopCreatedEvent       = protocol.LoopCreatedEvent
	BotActivityEvent       = protocol.BotActivityEvent
	RoomMessageEvent       = protocol.RoomMessageEvent
	TaskChange             = protocol.TaskChange
	LoopBoardRef           = protocol.LoopBoardRef
	ACPEvent               = protocol.ACPEvent
	PlanEvent              = protocol.PlanEvent
	GoalEvent              = protocol.GoalEvent
	ACPModeState           = protocol.ACPModeState
	ACPMode                = protocol.ACPMode
	PlanEntry              = protocol.PlanEntry
	ACPPlanEntry           = protocol.ACPPlanEntry
	ACPToolCall            = protocol.ACPToolCall
	ACPToolLocation        = protocol.ACPToolLocation
	ACPToolContent         = protocol.ACPToolContent
	ACPToolRuntime         = protocol.ACPToolRuntime
	ACPPermission          = protocol.ACPPermission
	VaultApprovalSpec      = protocol.VaultApprovalSpec
	VaultRequestSpec       = protocol.VaultRequestSpec
	ACPQuestion            = protocol.ACPQuestion
	ACPQuestionOption      = protocol.ACPQuestionOption
	ACPPermissionOption    = protocol.ACPPermissionOption
	ACPPermissionLocation  = protocol.ACPPermissionLocation
)

const (
	TypeVoiceMessage            = protocol.TypeVoiceMessage
	TypeVoiceDiagnostic         = protocol.TypeVoiceDiagnostic
	TypeAgentSession            = protocol.TypeAgentSession
	TypeAgentTask               = protocol.TypeAgentTask
	TypeArtifact                = protocol.TypeArtifact
	TypeSession                 = protocol.TypeSession
	TypeProject                 = protocol.TypeProject
	TypeMCPCatalog              = protocol.TypeMCPCatalog
	TypeQueueUpdated            = protocol.TypeQueueUpdated
	TypeTurnFinished            = protocol.TypeTurnFinished
	TypeLoopCreated             = protocol.TypeLoopCreated
	TypeBotActivity             = protocol.TypeBotActivity
	TypeBotTasks                = "bot_tasks_changed"
	TypeAgentSwitch             = protocol.TypeAgentSwitch
	TypeRoomMessage             = protocol.TypeRoomMessage
	TypeMCPApp                  = protocol.TypeMCPApp
	TypeSideChatMessage         = protocol.TypeSideChatMessage
	TypeProviderSubagent        = protocol.TypeProviderSubagent
	TypeGoalUpdate              = protocol.TypeGoalUpdate
	TypeGoalClear               = protocol.TypeGoalClear
	TypeACPMessage              = protocol.TypeACPMessage
	TypeACPThought              = protocol.TypeACPThought
	TypeMessageReactionsUpdated = protocol.TypeMessageReactionsUpdated
	SubagentRunning             = protocol.SubagentRunning
	SubagentCompleted           = protocol.SubagentCompleted
	SubagentFailed              = protocol.SubagentFailed
	SubagentCancelled           = protocol.SubagentCancelled
)

var (
	PlanCleared = protocol.PlanCleared
)

const (
	GoalStatusRequested     = protocol.GoalStatusRequested
	GoalStatusActive        = protocol.GoalStatusActive
	GoalStatusPaused        = protocol.GoalStatusPaused
	GoalStatusBlocked       = protocol.GoalStatusBlocked
	GoalStatusUsageLimited  = protocol.GoalStatusUsageLimited
	GoalStatusBudgetLimited = protocol.GoalStatusBudgetLimited
	GoalStatusComplete      = protocol.GoalStatusComplete
)
