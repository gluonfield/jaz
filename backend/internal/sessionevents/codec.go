package sessionevents

import "encoding/json"

const TypeCloudCommand = "cloud_local_input"
const TypeCloudLease = "cloud_lease"

// OutsideAgentTranscript are events Jaz records beside an agent; they never reach its native session.
var OutsideAgentTranscript = []string{TypeCloudLease, TypeQueueUpdated, TypeAgentSession, TypeVoiceMessage, TypeVoiceDiagnostic, TypeAgentSwitch, TypeBotActivity}

func NormalizeStoredPayload(e *Event) {
	if e == nil {
		return
	}
	switch e.Type {
	case TypeVoiceMessage:
		if e.Voice == nil && e.Content != "" {
			var message VoiceMessage
			if json.Unmarshal([]byte(e.Content), &message) == nil && message.ID != "" {
				e.Voice = &message
			}
		}
		if e.Voice != nil {
			e.Content = ""
		}
	case TypeAgentSession:
		if e.AgentSession == nil && e.Content != "" {
			var state AgentSession
			if json.Unmarshal([]byte(e.Content), &state) == nil {
				e.AgentSession = &state
			}
		}
		if e.AgentSession != nil {
			e.Content = ""
		}
	case TypeAgentTask:
		if e.AgentTask == nil && e.Content != "" {
			var task AgentTask
			if json.Unmarshal([]byte(e.Content), &task) == nil && task.ID != "" {
				e.AgentTask = &task
			}
		}
		if e.AgentTask != nil {
			e.Content = ""
		}
	case TypeArtifact:
		if e.Artifact != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var artifact PresentationEvent
		if err := json.Unmarshal([]byte(e.Content), &artifact); err == nil {
			e.Artifact = &artifact
			e.Content = ""
		}
	case TypeLoopCreated:
		if e.LoopCreated != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var loop LoopCreatedEvent
		if err := json.Unmarshal([]byte(e.Content), &loop); err == nil && loop.LoopID != "" {
			e.LoopCreated = &loop
			e.Content = ""
		}
	case TypeBotActivity:
		decodeContent(e, &e.BotActivity)
	case TypeRoomMessage:
		decodeContent(e, &e.RoomMessage)
	case TypeMCPApp:
		if e.MCPApp != nil {
			e.Content = ""
			return
		}
		var app MCPAppEvent
		if err := json.Unmarshal([]byte(e.Content), &app); err == nil && app.ServerID != "" && app.Tool != "" {
			e.MCPApp = &app
			e.Content = ""
		}
	case TypeProviderSubagent:
		if e.ProviderSubagent != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var subagent ProviderSubagentEvent
		if err := json.Unmarshal([]byte(e.Content), &subagent); err == nil && subagent.ID != "" {
			e.ProviderSubagent = &subagent
			e.Content = ""
		}
	case TypeSideChatMessage:
		if e.SideChat != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var side SideChatEvent
		if err := json.Unmarshal([]byte(e.Content), &side); err == nil && side.ID != "" {
			e.SideChat = &side
			e.Content = ""
		}
	case TypeGoalUpdate:
		if e.Goal != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var goal GoalEvent
		if err := json.Unmarshal([]byte(e.Content), &goal); err == nil && goal.Status != "" {
			e.Goal = &goal
			e.Content = ""
		}
	case TypeGoalClear:
		e.Goal = nil
		e.Content = ""
	}
}

func StoredPayload(e Event) string {
	switch e.Type {
	case TypeVoiceMessage:
		return encodeContent(e.Content, e.Voice)
	case TypeAgentSession:
		return encodeContent(e.Content, e.AgentSession)
	case TypeAgentTask:
		return encodeContent(e.Content, e.AgentTask)
	case TypeArtifact:
		return encodeContent(e.Content, e.Artifact)
	case TypeLoopCreated:
		return encodeContent(e.Content, e.LoopCreated)
	case TypeBotActivity:
		return encodeContent(e.Content, e.BotActivity)
	case TypeRoomMessage:
		return encodeContent(e.Content, e.RoomMessage)
	case TypeMCPApp:
		return encodeContent(e.Content, e.MCPApp)
	case TypeProviderSubagent:
		return encodeContent(e.Content, e.ProviderSubagent)
	case TypeSideChatMessage:
		return encodeContent(e.Content, e.SideChat)
	case TypeGoalUpdate:
		return encodeContent(e.Content, e.Goal)
	case TypeGoalClear:
		return ""
	}
	return e.Content
}

func SlimForStorage(e Event) Event {
	e.ACP = slimACPForStorage(e.ACP)
	if e.Type != "acp" || e.ACP == nil {
		return e
	}
	acp := *e.ACP
	acp.Assistant = ""
	acp.Thought = ""
	acp.ToolCalls = nil
	acp.Permissions = nil
	e.ACP = &acp
	return e
}

// slimACPForStorage returns a copy without session-constant fields: repeating
// titles, model metadata, and the mode catalog on every stored row dominated
// transcript payloads (~70-90% of bytes on tool-heavy threads). The slug stays
// embedded as a durable label fallback, and task-bearing events keep the
// current/plan mode ids that approval state reads. Migration 0014 applies the
// same rule to historical rows.
func slimACPForStorage(e *ACPEvent) *ACPEvent {
	if e == nil {
		return nil
	}
	slim := *e
	slim.Title = ""
	slim.ModelProvider = ""
	slim.Model = ""
	slim.ReasoningEffort = ""
	slim.Modes.AvailableModes = nil
	if len(slim.Plan) == 0 {
		slim.Modes = ACPModeState{}
	}
	return &slim
}

func decodeContent[T any](e *Event, target **T) {
	if *target == nil && e.Content != "" {
		var payload T
		if json.Unmarshal([]byte(e.Content), &payload) != nil {
			return
		}
		*target = &payload
	}
	if *target != nil {
		e.Content = ""
	}
}

func encodeContent[T any](content string, payload *T) string {
	if payload == nil {
		return content
	}
	if data, err := json.Marshal(payload); err == nil {
		return string(data)
	}
	return content
}
