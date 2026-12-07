package transcript

import (
	"strconv"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// attachReactions puts a thread's reactions on the page's records.
func attachReactions(page *storage.TranscriptPage, byMessage map[string][]storage.Reaction) {
	if len(byMessage) == 0 {
		return
	}
	for i := range page.Messages {
		page.Messages[i].Reactions = byMessage[strconv.FormatInt(page.Messages[i].Seq, 10)]
	}
	for i := range page.Events {
		id := eventMessageID(page.Events[i])
		if given := byMessage[id]; len(given) > 0 {
			page.Events[i].MessageReactions = &sessionevents.MessageReactions{MessageID: id, Reactions: given}
		}
	}
}

// eventMessageID is the key clients render an event's message under and react
// to it by: its projection where it has one, since that outlives the event's
// seq, and otherwise its stored seq.
func eventMessageID(event sessionevents.Event) string {
	if event.ProjectionKey != "" {
		return "e" + event.ProjectionKey
	}
	seq := event.SourceSeq
	if seq == 0 {
		seq = event.Seq
	}
	return "e" + event.SessionID + ":" + strconv.FormatInt(seq, 10)
}
