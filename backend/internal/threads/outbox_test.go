package threads

import (
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestOutboxExposesOnlyUndeliveredUserPrompts(t *testing.T) {
	entries := Outbox([]storage.QueuedMessage{
		{ID: "internal", Kind: storage.QueuedMessageKindInternal, Text: "private handoff", StartError: "rejected"},
		{ID: "waiting", Text: "queued"},
		{ID: "offline", CloudLocal: &storage.CloudLocalPrompt{}, Text: "pending"},
		{ID: "turn", ClientRequestID: "request", Text: "plan", StartError: "rejected"},
	})
	if len(entries) != 2 || entries[0].ClientRequestID != "offline" || entries[1].ClientRequestID != "request" {
		t.Fatalf("unexpected public deliveries: %+v", entries)
	}
}
