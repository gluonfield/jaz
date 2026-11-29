package memoryservice

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type Horizons struct {
	LongTerm  string
	ShortTerm string
	TodayName string
	Today     string
}

func ReadHorizons(root string, now time.Time) (Horizons, error) {
	longTerm, err := readHorizon(root, "LONG_TERM.md")
	if err != nil {
		return Horizons{}, err
	}
	shortTerm, err := readHorizon(root, "SHORT_TERM.md")
	if err != nil {
		return Horizons{}, err
	}
	todayName := "daily/" + now.Local().Format("2006-01-02") + ".md"
	today, err := readHorizon(root, todayName)
	if err != nil {
		return Horizons{}, err
	}
	return Horizons{LongTerm: longTerm, ShortTerm: shortTerm, TodayName: todayName, Today: dailyMemoryExcerpt(today)}, nil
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

// readHorizon reads a single prompt file from root, returning "" when the
// file does not exist or root is unset.
func readHorizon(root, name string) (string, error) {
	if root == "" {
		return "", nil
	}
	data, err := os.ReadFile(filepath.Join(root, name))
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", err
	}
	return strings.TrimSpace(string(data)), nil
}
