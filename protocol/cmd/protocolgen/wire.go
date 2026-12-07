package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"time"

	"github.com/gluonfield/jaz/protocol"
)

type shape map[string]any

const schemaRef = "#/components/schemas/"

func wireSchemas() map[string]shape {
	schemas := make(map[string]shape)
	for _, value := range []any{protocol.SessionEvent{}, protocol.HistoryCursor{}, protocol.HistoryValidators{}} {
		describe(reflect.TypeOf(value), schemas)
	}
	event := schemas["SessionEvent"]["properties"].(shape)
	event["seq"] = shape{"$ref": schemaRef + "Sequence", "description": "Durable sequence, or zero for an ephemeral notification."}
	event["content"] = shape{"type": "string", "description": "Assistant text is top-level, with append or replace semantics when a projection key is present. Thinking is represented in acp.thought."}
	schemas["ProjectionOp"] = shape{"type": "string", "enum": []protocol.ProjectionOp{protocol.ProjectionAppend, protocol.ProjectionReplace}}
	schemas["GoalStatus"] = shape{"type": "string", "enum": []protocol.GoalStatus{
		protocol.StatusRequested, protocol.StatusActive, protocol.StatusPaused, protocol.StatusBlocked,
		protocol.StatusUsageLimited, protocol.StatusBudgetLimited, protocol.StatusComplete,
	}}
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

func describe(t reflect.Type, schemas map[string]shape) shape {
	switch t {
	case reflect.TypeFor[time.Time]():
		return shape{"type": "string", "format": "date-time"}
	case reflect.TypeFor[json.RawMessage]():
		return shape{}
	case reflect.TypeFor[protocol.GoalStatus](), reflect.TypeFor[protocol.ProjectionOp]():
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
