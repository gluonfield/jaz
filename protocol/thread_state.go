package protocol

import (
	"cmp"
	"maps"
	"strings"
)

var threadStates = map[string]string{
	"running":     "running",
	"starting":    "running",
	"queued":      "running",
	"error":       "error",
	"failed":      "error",
	"interrupted": "interrupted",
	"cancelled":   "interrupted",
	"canceled":    "interrupted",
}

func ThreadState(raw string) string {
	return cmp.Or(threadStates[strings.ToLower(raw)], "idle")
}

func ThreadStateMap() map[string]string {
	return maps.Clone(threadStates)
}
