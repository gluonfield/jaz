package sessionview

import (
	"testing"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

func TestMessagesGiveAttachmentsTheirReaderPathButNoServerLocalDisplayURI(t *testing.T) {
	records := []storage.Message{{
		Blocks: []storage.Block{{
			Type:       storage.BlockTypeAttachment,
			ID:         "att_1",
			Name:       "report.pdf",
			URI:        "file:///srv/attachments/att_1-report.pdf",
			ServerPath: "/srv/attachments/att_1-report.pdf",
		}},
	}}

	block := Messages(records)[0].Blocks[0]
	if block.ServerPath != "/srv/attachments/att_1-report.pdf" || block.URI != "" {
		t.Fatalf("attachment block = %#v, want the reader path and no file URI", block)
	}
	if records[0].Blocks[0].URI == "" {
		t.Fatalf("the view mutated its input: %#v", records[0].Blocks[0])
	}
}

func TestEventsGiveSideChatAndGroupFilesTheirReaderPath(t *testing.T) {
	files := []protocol.Attachment{
		{ID: "f1", Name: "report.pdf", URI: "file:///srv/attachments/f1-report.pdf", ServerPath: "/srv/attachments/f1-report.pdf"},
		{ID: "f2", Name: "remote.png", URI: "https://example.com/remote.png", ServerPath: "/srv/attachments/f2-remote.png"},
	}
	want := []protocol.Attachment{
		{ID: "f1", Name: "report.pdf", ServerPath: "/srv/attachments/f1-report.pdf"},
		{ID: "f2", Name: "remote.png", URI: "https://example.com/remote.png", ServerPath: "/srv/attachments/f2-remote.png"},
	}
	side := Event(sessionevents.Event{Type: sessionevents.TypeSideChatMessage, SideChat: &sessionevents.SideChatEvent{ID: "side_1", Role: "user", Attachments: files}})
	group := Event(sessionevents.Event{Type: sessionevents.TypeRoomMessage, RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "user", Name: "You", Attachments: files}})
	for name, got := range map[string][]protocol.Attachment{"side chat": side.SideChat.Attachments, "group": group.RoomMessage.Attachments} {
		if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
			t.Fatalf("%s files = %+v, want %+v", name, got, want)
		}
	}
	if files[0].URI == "" {
		t.Fatal("the view mutated its input")
	}
}
