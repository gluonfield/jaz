package memoryservice

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestDailyMemoryExcerptKeepsWholeLines(t *testing.T) {
	header := "# Daily"
	entry := header + "\n\n- "
	full := entry + strings.Repeat("界", 5_000-utf8.RuneCountInString(entry))
	if got := dailyMemoryExcerpt(full); got != full {
		t.Fatal("an entry at the character limit should be injected in full")
	}
	if got := dailyMemoryExcerpt(full + "界"); !strings.HasPrefix(got, header+"\n\n") ||
		!strings.Contains(got, "`memory_search`") || strings.Contains(got, "界") {
		t.Fatal("an oversized line should be omitted entirely, with a search hint")
	}
}
