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
	body, _, ok := strings.Cut(formatting[1], "\n\n## Widgets, artifacts and documents")
	if !ok {
		t.Fatal("v1 chat policy omitted the chat surface")
	}
	hash := sha256.Sum256([]byte(body))
	if got := hex.EncodeToString(hash[:]); got != "a513cecf6bdcd5d2ffe59a3619af16583ab975d80384b45288a62b4c7334a615" {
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
