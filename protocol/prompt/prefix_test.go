package prompt

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
)

func TestV1CommonFormattingPolicy(t *testing.T) {
	thread := Prefix(Thread, Chat, ACP)
	formatting := strings.SplitN(thread, "## Formatting\n", 2)
	if len(formatting) != 2 {
		t.Fatal("v1 chat policy omitted Formatting")
	}
	body, _, ok := strings.Cut(formatting[1], "\n\n## Artifacts, apps and documents")
	if !ok {
		t.Fatal("v1 chat policy omitted the chat surface")
	}
	hash := sha256.Sum256([]byte(body))
	if got := hex.EncodeToString(hash[:]); got != "8170d4d3bcf2690f75059125caa636a65213b583f7adeb657dc1f6318c95a0f1" {
		t.Fatalf("formatting revision changed: %s", got)
	}
	for _, role := range []Role{Thread, Bot} {
		for _, surface := range []Surface{Chat, Widget, Canvas} {
			if !strings.Contains(Prefix(role, surface, ACP), "## Formatting\n"+body) {
				t.Fatalf("%s/%s differs from shared formatting", role, surface)
			}
		}
	}
}
