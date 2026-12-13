package mcpapp

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestModelResultPreservesApplicationDataAndUnchangedWireBytes(t *testing.T) {
	plain := json.RawMessage(`{ "structuredContent":{"_meta":{"public":true},"id":9007199254740993}, "content":[{"type":"text","text":"<answer>"}] }`)
	if !bytes.Equal(plain, ModelResult(plain)) {
		t.Fatal("unchanged model result was re-encoded")
	}
	raw := json.RawMessage(`{"_meta":{"private":1},"content":[null,"x",{"type":"text","text":"answer","_meta":{"private":2}},{"type":"resource","resource":{"uri":"ui://doc","text":"details","_meta":{"private":3}}}],"structuredContent":{"_meta":{"public":true},"id":9007199254740993}}`)
	got := ModelResult(raw)
	for _, field := range []string{"answer", "details", "ui://doc", "9007199254740993", `"_meta":{"public":true}`} {
		if !bytes.Contains(got, []byte(field)) || bytes.Contains(got, []byte("private")) {
			t.Fatalf("model result lost data or leaked private fields: %s", got)
		}
	}
}
