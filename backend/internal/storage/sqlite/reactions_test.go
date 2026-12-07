package sqlite

import (
	"errors"
	"reflect"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestMessageReactionsToggleInTheOrderGiven(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(session.ID, storage.Message{Role: "user", Content: "hello"}); err != nil {
		t.Fatal(err)
	}
	change := func(messageID, emoji string, action storage.ReactionAction, want ...string) {
		t.Helper()
		given, err := store.ChangeMessageReaction(t.Context(), session.ID, messageID, emoji, action)
		if err != nil {
			t.Fatal(err)
		}
		emojis := []string{}
		for _, reaction := range given {
			if reaction.Count != 1 || !reaction.ReactedByMe {
				t.Fatalf("reaction = %+v", reaction)
			}
			emojis = append(emojis, reaction.Emoji)
		}
		if !reflect.DeepEqual(emojis, append([]string{}, want...)) {
			t.Fatalf("%s %s on %s left %v, want %v", action, emoji, messageID, emojis, want)
		}
	}
	change("1", "👍", storage.ReactionToggle, "👍")
	change("1", "❤️", storage.ReactionAdd, "👍", "❤️")
	change("1", "❤️", storage.ReactionAdd, "👍", "❤️")
	change("1", "👍", storage.ReactionToggle, "❤️")
	change("1", "👍", storage.ReactionRemove, "❤️")
	change("e"+session.ID+":7", "✅", storage.ReactionToggle, "✅")

	if _, err := store.ChangeMessageReaction(t.Context(), session.ID, "2", "👍", storage.ReactionToggle); !errors.Is(err, storage.ErrMessageNotFound) {
		t.Fatalf("reaction to a message the thread does not hold = %v", err)
	}
	byMessage, err := store.MessageReactions(t.Context(), session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(byMessage) != 2 || byMessage["1"][0].Emoji != "❤️" || byMessage["e"+session.ID+":7"][0].Emoji != "✅" {
		t.Fatalf("thread reactions = %+v", byMessage)
	}
}
