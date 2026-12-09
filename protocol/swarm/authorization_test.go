package swarm

import "testing"

func TestExplicitStart(t *testing.T) {
	for text, want := range map[string]bool{
		"/swarm Review changes":                      true,
		"Please start a swarm to review changes.":    true,
		"I authorize you to start a swarm.":          true,
		"Yes, use swarm.":                            true,
		"Should we use /swarm?":                      false,
		"Don't use a swarm.":                         false,
		"Use swarm for this if no one is available.": false,
		"> /swarm":                        false,
		"/swarm-status":                   false,
		"Run three subagents in parallel": false,
	} {
		if got := ExplicitStart(text); got != want {
			t.Errorf("ExplicitStart(%q) = %t, want %t", text, got, want)
		}
	}
}
