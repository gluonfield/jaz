package sessionview

import (
	"strings"

	"github.com/gluonfield/jaz/backend/internal/goal"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

type EventResponse = protocol.SessionEvent

func Events(events []sessionevents.Event) []EventResponse {
	out := make([]EventResponse, 0, len(events))
	for _, event := range events {
		out = append(out, Event(event))
	}
	return out
}

func Event(event sessionevents.Event) EventResponse {
	publicGoal := goal.PublicStateFrom(event.Goal)
	if event.SideChat != nil && len(event.SideChat.Attachments) > 0 {
		sideChat := *event.SideChat
		sideChat.Attachments = attachments(sideChat.Attachments)
		event.SideChat = &sideChat
	}
	if event.RoomMessage != nil && len(event.RoomMessage.Attachments) > 0 {
		room := *event.RoomMessage
		room.Attachments = attachments(room.Attachments)
		event.RoomMessage = &room
	}
	return event.Wire(publicGoal)
}

type Message struct {
	storage.Message
	ClientMessageID string `json:"client_message_id,omitempty"`
}

func Messages(records []storage.Message) []Message {
	var out []Message
	for _, record := range records {
		blocks := append([]storage.Block(nil), record.Blocks...)
		record.Blocks = blocks[:0]
		message := Message{Message: record}
		for _, block := range blocks {
			switch block.Type {
			case storage.BlockTypeAttachment:
				block.ServerPath = ""
				block.URI = displayURI(block.URI)
			case storage.BlockTypeClientRequest:
				message.ClientMessageID = block.RequestID
				continue
			}
			message.Blocks = append(message.Blocks, block)
		}
		out = append(out, message)
	}
	return out
}

func attachments(in []protocol.Attachment) []protocol.Attachment {
	out := append([]protocol.Attachment(nil), in...)
	for i := range out {
		out[i].ServerPath = ""
		out[i].URI = displayURI(out[i].URI)
	}
	return out
}

func displayURI(uri string) string {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(uri)), "file:") {
		return ""
	}
	return uri
}
