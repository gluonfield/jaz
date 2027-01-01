package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"time"

	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/swarm"
)

type shape map[string]any

const schemaRef = "#/components/schemas/"

func wireSchemas() map[string]shape {
	schemas := make(map[string]shape)
	for _, value := range []any{protocol.BotArtifactPage{}, protocol.BotThreadPage{}, protocol.SubmitTurn{}, protocol.SteerTurn{}, protocol.AgentInput{}, protocol.InputResult{}, protocol.TurnSubmission{}, protocol.Queue{}, protocol.SessionEvent{}, protocol.HistoryCursor{}, protocol.HistoryValidators{}, swarm.Swarm{}, swarm.SwarmOverview{}} {
		describe(reflect.TypeOf(value), schemas)
	}
	schemas["BotThreadRow"]["properties"].(shape)["section"] = stringEnum("waiting", "working", "resolved", "stopped")
	delete(schemas["SubmitTurn"]["properties"].(shape), "execution_mode")
	mode := stringEnum("steer", "queue")
	mode["default"] = "steer"
	mode["description"] = "Send appears in the transcript immediately and steers a supported active turn. Only explicit queue adds a waiting prompt to the editable queue. Bots reject queue."
	schemas["SubmitTurn"]["properties"].(shape)["mode"] = mode
	schemas["TurnSubmission"]["properties"].(shape)["queued"] = shape{"type": "boolean", "description": "True while an explicitly queued prompt is waiting in the public queue."}
	for _, name := range []string{"SteerTurn", "AgentInput"} {
		steer := schemas[name]["properties"].(shape)
		steer["mode"] = stringEnum("steer", "queue", "interrupt")
		for _, field := range []string{"images", "attachment_ids", "goal_requested", "execution_mode"} {
			delete(steer, field)
		}
	}
	delete(schemas["AgentInput"], "required")
	describe(reflect.TypeFor[protocol.ThreadPrompt](), schemas)
	schemas["InitialMessage"] = schemas["ThreadPrompt"]
	delete(schemas["InitialMessage"]["properties"].(shape), "attachment_ids")
	delete(schemas, "ThreadPrompt")
	queue := schemas["Queue"]["properties"].(shape)
	queue["allowed_actions"] = shape{"type": "array", "items": stringEnum("edit", "delete", "reorder", "steer")}
	prompt := schemas["QueuedPrompt"]
	prompt["properties"].(shape)["action"] = shape{"$ref": schemaRef + "QueuedAction"}
	schemas["QueuedAction"] = stringEnum("archive", "unarchive", "compact", "repo/commit", "repo/push", "repo/merge", "repo/merge-from-main", "repo/restore-worktree")
	schemas["QueuedTurn"] = shape{"allOf": []shape{
		{"$ref": schemaRef + "Turn"},
		{"type": "object", "required": []string{"message"}, "properties": shape{"message": prompt}},
	}}
	delete(schemas, "QueuedPrompt")
	states := stringEnum("idle", "running", "error", "interrupted")
	states["x-jaz-state-map"] = protocol.ThreadStateMap()
	states["default"] = protocol.ThreadState("")
	schemas["ThreadState"] = states
	schemas["MemberState"] = stringEnum(swarm.Waiting, swarm.Working, swarm.Stopped, swarm.Killed)
	event := schemas["SessionEvent"]["properties"].(shape)
	event["seq"] = shape{"$ref": schemaRef + "Sequence", "description": "Durable sequence, or zero for an ephemeral notification."}
	event["content"] = shape{"type": "string", "description": "Assistant text is top-level, with append or replace semantics when a projection key is present. Thinking is represented in acp.thought."}
	schemas["ProjectionOp"] = stringEnum(protocol.ProjectionAppend, protocol.ProjectionReplace)
	schemas["AssistantPhase"] = stringEnum(protocol.PhaseCommentary, protocol.PhasePartialAnswer, protocol.PhaseFinalAnswer)
	schemas["GoalStatus"] = stringEnum(
		protocol.StatusRequested, protocol.StatusActive, protocol.StatusPaused, protocol.StatusBlocked,
		protocol.StatusUsageLimited, protocol.StatusBudgetLimited, protocol.StatusComplete,
	)
	schemas["PresentationKind"] = stringEnum(protocol.PresentationArtifact, protocol.PresentationPluginView, protocol.PresentationCanvas, protocol.PresentationMap, protocol.PresentationApp)
	schemas["ProviderSubagentStatus"] = stringEnum(protocol.SubagentRunning, protocol.SubagentCompleted, protocol.SubagentFailed, protocol.SubagentCancelled)
	schemas["ArtifactCard"]["properties"].(shape)["kind"] = stringEnum("artifact", "document")
	presentation := schemas["PresentationEvent"]
	properties := presentation["properties"].(shape)
	var variants []shape
	for _, entry := range []struct {
		kind    protocol.PresentationKind
		payload string
	}{
		{protocol.PresentationArtifact, "artifact"}, {protocol.PresentationPluginView, "view"},
		{protocol.PresentationCanvas, ""}, {protocol.PresentationMap, "map"}, {protocol.PresentationApp, "app"},
	} {
		fields := shape{"kind": stringEnum(entry.kind)}
		required := []string{"kind"}
		if entry.payload != "" {
			fields[entry.payload] = properties[entry.payload]
			required = append(required, entry.payload)
			delete(properties, entry.payload)
		}
		variants = append(variants, shape{"properties": fields, "required": required})
	}
	presentation["oneOf"] = variants
	schemas["VoiceMessage"]["properties"].(shape)["role"] = stringEnum("user", "assistant")
	schemas["RoomMessageEvent"]["properties"].(shape)["speaker"] = stringEnum("user", "bot")
	schemas["BotActivityEvent"]["properties"].(shape)["kind"] = stringEnum("routine", "message_sent", "message_received", "group", "unreachable", "file_changed", "file_edited")
	schemas["MCPAppEvent"]["properties"].(shape)["arguments"] = shape{"type": "object", "additionalProperties": true}
	for name, fields := range map[string][]string{
		"Place":        {"latitude", "longitude"},
		"AgentSession": {"commands", "config_options"},
	} {
		props := schemas[name]["properties"].(shape)
		for _, field := range fields {
			props[field] = shape{"anyOf": []shape{props[field].(shape), {"type": "null"}}}
		}
	}
	cursors := schemas["HistoryCursor"]["properties"].(shape)
	for name, description := range map[string]string{
		"oldest_seq":       "First source sequence in the window, or zero for an empty window. Use as before_seq.",
		"server_head_seq":  "Latest durable sequence when the page was read.",
		"replay_cursor":    "Inclusive source boundary represented by this page. Latest and exhausted forward pages reach server_head_seq.",
		"history_revision": "Persisted transcript generation. Appends preserve it; history rewrites invalidate older cursors.",
	} {
		cursors[name] = shape{"$ref": schemaRef + "Sequence", "description": description}
	}
	validators := schemas["HistoryValidators"]["properties"].(shape)
	validators["metadata_etag"] = shape{"type": "string", "description": "Quoted validator for session metadata, independent of the journal cursor."}
	validators["history_view"] = shape{"type": "string", "description": "Opaque validator for this history revision and its session metadata."}
	return schemas
}

func stringEnum[T ~string](values ...T) shape {
	return shape{"type": "string", "enum": values}
}

func describe(t reflect.Type, schemas map[string]shape) shape {
	switch t {
	case reflect.TypeFor[time.Time]():
		return shape{"type": "string", "format": "date-time"}
	case reflect.TypeFor[json.RawMessage]():
		return shape{}
	case reflect.TypeFor[swarm.MemberState](), reflect.TypeFor[protocol.GoalStatus](), reflect.TypeFor[protocol.ProjectionOp](), reflect.TypeFor[protocol.AssistantPhase](),
		reflect.TypeFor[protocol.PresentationKind](), reflect.TypeFor[protocol.ProviderSubagentStatus]():
		return shape{"$ref": schemaRef + t.Name()}
	}
	switch t.Kind() {
	case reflect.Pointer:
		return describe(t.Elem(), schemas)
	case reflect.Struct:
		name := t.Name()
		if _, found := schemas[name]; !found {
			properties := shape{}
			var required []string
			fields(t, schemas, properties, &required, false)
			schema := shape{"type": "object", "properties": properties}
			if len(required) > 0 {
				schema["required"] = required
			}
			schemas[name] = schema
		}
		return shape{"$ref": schemaRef + name}
	case reflect.Slice:
		return shape{"type": "array", "items": describe(t.Elem(), schemas)}
	case reflect.Map:
		return shape{"type": "object", "additionalProperties": describe(t.Elem(), schemas)}
	case reflect.String:
		return shape{"type": "string"}
	case reflect.Bool:
		return shape{"type": "boolean"}
	case reflect.Int, reflect.Int64:
		return shape{"type": "integer"}
	case reflect.Float64:
		return shape{"type": "number"}
	case reflect.Interface:
		return shape{}
	default:
		panic("no JSON schema for " + t.String())
	}
}

func fields(t reflect.Type, schemas map[string]shape, properties shape, required *[]string, optional bool) {
	for field := range t.Fields() {
		tag := field.Tag.Get("json")
		name, options, _ := strings.Cut(tag, ",")
		if name == "-" || !field.IsExported() {
			continue
		}
		if field.Anonymous && name == "" {
			continue
		}
		if _, found := properties[name]; found {
			continue
		}
		if name == "" {
			panic("missing JSON tag for " + t.Name() + "." + field.Name)
		}
		properties[name] = describe(field.Type, schemas)
		if optional || strings.Contains(options, "omit") {
			continue
		}
		*required = append(*required, name)
	}
	for field := range t.Fields() {
		if field.Anonymous && field.Tag.Get("json") == "" {
			fields(deref(field.Type), schemas, properties, required, optional || field.Type.Kind() == reflect.Pointer)
		}
	}
}

func deref(t reflect.Type) reflect.Type {
	if t.Kind() == reflect.Pointer {
		return t.Elem()
	}
	return t
}
