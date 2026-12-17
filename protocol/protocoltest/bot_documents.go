package protocoltest

import (
	"encoding/json"
	"testing"

	"github.com/gluonfield/jaz/protocol/botdoc"
)

func BotDocuments(t testing.TB, peer string, call func(string, map[string]any, bool) []byte) {
	t.Helper()
	for _, kind := range []string{"instructions", "memory"} {
		read := func() botdoc.Document {
			t.Helper()
			var doc botdoc.Document
			if err := json.Unmarshal(call("bot_document_get", map[string]any{"kind": kind}, false), &doc); err != nil {
				t.Fatal(err)
			}
			return doc
		}
		if doc := read(); doc.Content != "" || doc.Version != "" {
			t.Fatalf("initial %s = %+v", kind, doc)
		}
		call("bot_document_get", map[string]any{"kind": kind, "bot_id": peer}, true)
		call("bot_document_update", map[string]any{"kind": kind, "content": "wrong bot", "version": "", "bot_id": peer}, true)
		call("bot_document_update", map[string]any{"kind": kind, "content": "unversioned"}, true)
		edit := map[string]any{"kind": kind, "content": "first", "version": ""}
		call("bot_document_update", edit, false)
		first := read()
		if first.Content != "first" || first.Version == "" {
			t.Fatalf("created %s = %+v", kind, first)
		}
		edit["version"] = first.Version
		edit["content"] = "own " + kind
		call("bot_document_update", edit, false)
		edit["content"] = "stale"
		call("bot_document_update", edit, true)
		if doc := read(); doc.Content != "own "+kind || doc.Version == first.Version {
			t.Fatalf("after stale %s save = %+v", kind, doc)
		}
	}
}
