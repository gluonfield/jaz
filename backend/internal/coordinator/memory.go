package coordinator

import (
	"context"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wins/jaz/backend/internal/instructions"
	"github.com/wins/jaz/backend/internal/templates/jazplatform"
)

func cloudMemoryData(ctx context.Context, store instructions.Store, cloud *CloudScope) (*jazplatform.MemoryData, error) {
	longTerm, err := readInstruction(ctx, store, instructions.Key{
		OrgID:   cloud.OrgID,
		Scope:   instructions.ScopeUser,
		ScopeID: cloud.UserID,
		Kind:    instructions.KindLongTerm,
	})
	if err != nil {
		return nil, err
	}
	shortTerm, err := readInstruction(ctx, store, instructions.Key{
		OrgID:   cloud.OrgID,
		Scope:   instructions.ScopeUser,
		ScopeID: cloud.UserID,
		Kind:    instructions.KindShortTerm,
	})
	if err != nil {
		return nil, err
	}
	return &jazplatform.MemoryData{
		CloudDB:             true,
		LongTerm:            orEmpty(longTerm),
		ShortTerm:           orEmpty(shortTerm),
		ShortTermCharacters: utf8.RuneCountInString(shortTerm),
	}, nil
}

// memoryData loads the jazmem horizons injected into every turn. The memory
// protocol text lives in jazplatform.tmpl next to the rendered block. The
// horizons always render — "(empty)" when blank — so every agent sees the
// memory structure; daily pages appear only once something was captured.
// Missing files read as "" (ReadPromptFile); real read errors propagate so
// memory never vanishes silently.
func memoryData(memoryRoot string, now time.Time) (*jazplatform.MemoryData, error) {
	if strings.TrimSpace(memoryRoot) == "" {
		return nil, nil
	}
	longTerm, err := ReadPromptFile(memoryRoot, "LONG_TERM.md")
	if err != nil {
		return nil, err
	}
	shortTerm, err := ReadPromptFile(memoryRoot, "SHORT_TERM.md")
	if err != nil {
		return nil, err
	}
	data := &jazplatform.MemoryData{
		Root:                strings.TrimSpace(memoryRoot),
		LongTerm:            orEmpty(longTerm),
		ShortTerm:           orEmpty(shortTerm),
		ShortTermCharacters: utf8.RuneCountInString(shortTerm),
	}
	data.TodayName = "daily/" + now.Local().Format("2006-01-02") + ".md"
	today, err := ReadPromptFile(memoryRoot, data.TodayName)
	if err != nil {
		return nil, err
	}
	data.Today = dailyMemoryExcerpt(today)
	return data, nil
}

var dailyEntryMarker = regexp.MustCompile(`^(?:#{1,6}|[-+*]|[0-9]{1,9}[.)])[ \t]`)

func dailyMemoryExcerpt(content string) string {
	const limit = 5_000
	const note = "_Daily memory truncated. Earlier entries from today remain searchable via `memory_search`._"
	content = strings.ReplaceAll(content, "\r\n", "\n")
	if utf8.RuneCountInString(content) <= limit {
		return content
	}

	header, body := splitDailyMemoryHeader(content)
	excerpt := note
	if header != "" && utf8.RuneCountInString(header)+2+len(note) <= limit {
		excerpt = header + "\n\n" + note
	}
	budget := limit - utf8.RuneCountInString(excerpt) - 2
	remaining := utf8.RuneCountInString(body)
	paragraphStart := true
	for line := range strings.SplitAfterSeq(body, "\n") {
		blank := strings.TrimSpace(line) == ""
		if remaining <= budget && !blank &&
			((paragraphStart && strings.TrimLeft(line, " \t") == line) || dailyEntryMarker.MatchString(line)) {
			return excerpt + "\n\n" + body
		}
		paragraphStart = blank
		remaining -= utf8.RuneCountInString(line)
		body = body[len(line):]
	}
	return excerpt
}

func splitDailyMemoryHeader(content string) (header, body string) {
	body = content
	if strings.HasPrefix(body, "---\n") {
		if _, after, ok := strings.Cut(body[3:], "\n---\n"); ok {
			body = after
		}
	}
	body = strings.TrimLeft(body, "\n")
	if strings.HasPrefix(body, "# ") {
		_, body, _ = strings.Cut(body, "\n")
	}
	return strings.TrimRight(content[:len(content)-len(body)], "\n"), strings.TrimLeft(body, "\n")
}

func orEmpty(content string) string {
	if content == "" {
		return "(empty)"
	}
	return content
}
