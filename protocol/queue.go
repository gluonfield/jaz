package protocol

import (
	"encoding/json"
	"errors"
	"strings"
)

type QueueMutation struct {
	Op      string   `json:"op"`
	ID      string   `json:"id,omitempty"`
	IDs     []string `json:"ids,omitzero"`
	Message struct {
		Text   string `json:"text"`
		Action string `json:"action,omitempty"`
	} `json:"message,omitzero"`
}

func (m *QueueMutation) Normalize() error {
	switch m.Op {
	case "reorder":
		if m.IDs == nil {
			return errors.New("queue IDs are required")
		}
		return nil
	case "edit":
		m.Message.Text = strings.TrimSpace(m.Message.Text)
		if m.Message.Text == "" {
			return errors.New("message.text is required")
		}
	case "delete", "steer":
	default:
		return errors.New("op must be edit, delete, reorder, or steer")
	}
	m.ID = strings.TrimSpace(m.ID)
	if m.ID == "" {
		return errors.New("queue ID is required")
	}
	return nil
}

type QueuedPrompt struct {
	ThreadPrompt
	Action string   `json:"action,omitempty"`
	Quotes []string `json:"quotes,omitempty"`
}

type QueuedTurn struct {
	Turn
	Message QueuedPrompt `json:"message"`
}

type Queue struct {
	Queue          []QueuedTurn `json:"queue"`
	PendingSteers  []QueuedTurn `json:"pending_steers"`
	AllowedActions []string     `json:"allowed_actions"`
	Revision       string       `json:"revision"`
}

func QueueState(waiting, pending []QueuedTurn, writable, steer bool) Queue {
	if waiting == nil {
		waiting = []QueuedTurn{}
	}
	if pending == nil {
		pending = []QueuedTurn{}
	}
	actions := []string{}
	if writable {
		actions = append(actions, "edit", "delete", "reorder")
		if steer {
			actions = append(actions, "steer")
		}
	}
	state := Queue{Queue: waiting, PendingSteers: pending, AllowedActions: actions}
	data, _ := json.Marshal(state)
	state.Revision = ETag(data)
	return state
}
