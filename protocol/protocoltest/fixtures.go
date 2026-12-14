// Package protocoltest supplies the same requests to Local and Cloud integration tests.
package protocoltest

import (
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/prompt"
)

const Delivery = "Both quotes verified."

type TaskCall struct {
	Tool  string
	Args  map[string]any
	Error string
}

func TaskDelivery(id int64) []TaskCall {
	const update = "bot_task_update"
	complete := map[string]any{
		"id": id, "status": "completed", "message": Delivery,
		"name": "", "request": "", "next": "", "answered_question": 0, "check_at": "", "depends_on": []int64{},
	}
	return []TaskCall{
		{"bot_task_list", map[string]any{"limit": 1}, `does not accept "limit"`},
		{"bot_task_create", map[string]any{}, "requires request"},
		{"bot_task_create", map[string]any{"request": "Unwanted", "status": "pending"}, `does not accept "status"`},
		{"bot_task_create", map[string]any{"request": "Unwanted", "name": "Tighten the bot prompt across Local and Cloud"}, "name must be at most 40 characters"},
		{update, map[string]any{"status": "completed"}, "requires id"},
		{update, map[string]any{"id": "1"}, "id must be an integer"},
		{update, map[string]any{"id": nil}, "id must be an integer"},
		{update, map[string]any{"id": id, "ID": id, "unknown": ""}, `does not accept "ID"`},
		{update, map[string]any{"id": id, "status": "done"}, "status must be one of"},
		{update, map[string]any{"id": id, "next": nil}, "next must be a string"},
		{update, map[string]any{"id": id, "depends_on": []any{nil}}, "depends_on[0] must be an integer"},
		{update, map[string]any{"id": id, "status": "completed", "message": Delivery, "next": "More"}, "id, status and message only"},
		{update, complete, ""},
		{update, complete, "no such open task"},
	}
}

const (
	EmptyReply = `{"text":" ","contexts":[{"type":"reply","role":"assistant","text":"previous answer"}],"attachment_ids":[" "]}`
	Queue      = `{"mode":"queue","client_request_id":"later","text":"wait for completion"}`
	SteerText  = "Change direction"
	Steer      = `{"mode":"steer","client_request_id":"change","text":"  ` + SteerText + `  ","contexts":[{"type":"selection","text":" label ","comment":" check "},{"type":"selection","text":" "}]}`
	Retry      = `{"client_request_id":"change","text":"` + SteerText + `","contexts":[{"type":"selection","text":"label","comment":"check"}]}`
	Conflict   = `{"client_request_id":"change","text":"` + SteerText + `","contexts":[{"type":"selection","text":"label","comment":"replace"}]}`
)

var SteerContext = prompt.MessageContextText([]protocol.MessageContext{
	{Type: protocol.ContextTypeSelection, Text: "label", Comment: "check"},
})

var SteerPrompt = prompt.JoinUserInput(SteerText, SteerContext)
