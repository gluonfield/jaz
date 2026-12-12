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
	if got := hex.EncodeToString(hash[:]); got != "a2c70265cc9ec90ae6668a7e289d0267fdcf2d3d36de919e91b5a083c6a1fd1f" {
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
