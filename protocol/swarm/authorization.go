package swarm

import "strings"

// ExplicitStart recognizes an opt-in in the user's own message.
func ExplicitStart(text string) bool {
	fields := strings.Fields(text)
	if len(fields) > 0 && strings.EqualFold(fields[0], "/swarm") {
		return true
	}
	first, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(text)), "\n")
	first = strings.TrimPrefix(strings.TrimSpace(strings.TrimRight(first, ".!")), "please ")
	if strings.Contains(first, "?") || strings.Contains(first, " if ") || strings.Contains(first, " unless ") {
		return false
	}
	for _, phrase := range []string{
		"use swarm", "use jaz swarm", "use a swarm", "start a swarm", "start a swarm board", "start a jaz swarm",
		"launch a swarm", "run a swarm", "create a swarm", "go ahead and start a swarm",
		"i authorize swarm", "i authorize you to use swarm", "i authorize you to start a swarm",
		"yes, use swarm", "yes, start a swarm",
	} {
		if first == phrase || strings.HasPrefix(first, phrase+" to ") || strings.HasPrefix(first, phrase+" for ") {
			return true
		}
	}
	return false
}
