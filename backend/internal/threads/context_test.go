package threads

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestContextSearchesToolOutputButReturnsOnlySummaries(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	session, err := store.CreateSession(storage.CreateSession{Slug: "child-review", Title: "Child review"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(session.ID,
		storage.Message{Role: "system", Content: "private system prompt"},
		storage.Message{Role: "user", Content: "Review the payment flow."},
		storage.Message{Role: "assistant", Blocks: []storage.Block{
			{Type: storage.BlockTypeReasoning, Text: "private reasoning"},
			{Type: storage.BlockTypeTool, ID: "tool-1", Name: "exec", InputJSON: `{"cmd":"cat secret"}`, Result: "FAIL payment TestCheckout panic: nil cart " + strings.Repeat("secret output ", 80)},
		}},
		storage.Message{Role: "assistant", Content: "I fixed the TestCheckout nil cart panic."},
	); err != nil {
		t.Fatal(err)
	}

	service := NewService(sqlitestore.NewSearchQueries(store), store)
	read := func(query string) ContextResponse {
		t.Helper()
		got, err := service.Context(t.Context(), ContextRequest{Session: session.ID, Query: query, Limit: 10})
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(got)
		if err != nil {
			t.Fatal(err)
		}
		for _, hidden := range []string{"private system", "private reasoning", "secret output", "cat secret", "FAIL payment"} {
			if strings.Contains(string(raw), hidden) {
				t.Fatalf("leaked %q in %s", hidden, raw)
			}
		}
		return got
	}
	got := read("")
	if got.Session.ID != session.ID || got.Session.MessageCount != 3 {
		t.Fatalf("session summary = %#v", got.Session)
	}
	if len(got.Messages) != 3 {
		t.Fatalf("messages = %#v, want user, tool summary, assistant", got.Messages)
	}
	if got.Messages[1].Role != "assistant" || len(got.Messages[1].Tools) != 1 || got.Messages[1].Tools[0].Name != "exec" {
		t.Fatalf("tool summary message = %#v", got.Messages[1])
	}
	if got.ToolCounts["exec"] != 1 {
		t.Fatalf("tool counts = %#v", got.ToolCounts)
	}
	got = read("TestCheckout panic")
	if got.Mode != "query" || got.MatchCount != 2 {
		t.Fatalf("query response = %#v", got)
	}
	if len(got.Messages) != 2 || !got.Messages[0].Matched || !got.Messages[1].Matched {
		t.Fatalf("query messages = %#v", got.Messages)
	}
}
