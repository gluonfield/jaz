package coordinator

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/wins/jaz/backend/internal/visualize"
)

func TestPromptCombinesCoordinatorFiles(t *testing.T) {
	root := t.TempDir()
	write(t, root, "AGENTS.md", "agents")

	now := time.Date(2026, 6, 2, 9, 8, 7, 0, time.FixedZone("BST", 3600))
	workspace := filepath.Join(root, "workspaces", "default")
	prompt, err := prompt(context.Background(), root, workspace, "", "skills", nil, nil, false, visualize.SurfaceChat, now, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	assertOrder(t, prompt, "You are Jaz", "## Jaz platform", "## Runtime paths", root+": runtime state", filepath.Join(root, "workspaces", "default")+": default workspace.", "## AGENTS.md\n\nagents", "skills", "Date: June 2, 2026", "Time: 09:08:07 BST", "Timezone: BST (UTC+01:00)", "Weekday: Tuesday", "Current working directory: "+workspace, "Device: Desktop")
	if strings.Contains(prompt, "## SOUL.md") {
		t.Fatalf("prompt must not include retired SOUL.md section:\n%s", prompt)
	}
}

func TestPromptOmitsMissingFiles(t *testing.T) {
	prompt, err := Prompt(t.TempDir(), "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, "## AGENTS.md\n\n(empty)") || strings.Contains(prompt, "## SOUL.md") {
		t.Fatalf("missing files must render AGENTS.md as (empty) and omit SOUL.md:\n%s", prompt)
	}
}

func TestPromptIgnoresHeartbeatFile(t *testing.T) {
	root := t.TempDir()
	write(t, root, "HEARTBEAT.md", "heartbeat")

	prompt, err := Prompt(root, "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(prompt, "HEARTBEAT.md") || strings.Contains(prompt, "heartbeat") {
		t.Fatalf("prompt includes retired heartbeat file:\n%s", prompt)
	}
}

func write(t *testing.T, root, name, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func assertOrder(t *testing.T, value string, parts ...string) {
	t.Helper()
	offset := 0
	for _, part := range parts {
		i := strings.Index(value[offset:], part)
		if i < 0 {
			t.Fatalf("missing %q in:\n%s", part, value)
		}
		offset += i + len(part)
	}
}

func TestPromptInjectsMemoryHorizons(t *testing.T) {
	root := t.TempDir()
	memoryRoot := t.TempDir()
	write(t, root, "AGENTS.md", "agents")
	write(t, memoryRoot, "LONG_TERM.md", "# Long Term Memory\n\n- Goal: $5m through agent products.")
	write(t, memoryRoot, "SHORT_TERM.md", "# Short Term Memory\n\n- Focus: 🧠 memory.")
	if err := os.MkdirAll(filepath.Join(memoryRoot, "daily"), 0o755); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 6, 10, 9, 0, 0, 0, time.UTC)
	today := now.Local().Format("2006-01-02")
	write(t, memoryRoot, "daily/"+today+".md", "# Daily\n\n- shipped provenance fields")

	got, err := prompt(context.Background(), root, "", memoryRoot, "", nil, nil, false, visualize.SurfaceChat, now, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	assertOrder(t, got,
		"## Jaz platform",
		"## AGENTS.md",
		"## memory\n", "Capture as you go", "current size is 39/5,000 characters",
		"## memory/LONG_TERM.md", "$5m through agent products",
		"## memory/SHORT_TERM.md", "🧠 memory",
		"## memory/daily/"+today+".md", "shipped provenance fields",
	)

	missing, err := prompt(context.Background(), root, "", t.TempDir(), "", nil, nil, false, visualize.SurfaceChat, now, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(missing, "## memory/LONG_TERM.md\n\n(empty)") || !strings.Contains(missing, "## memory/SHORT_TERM.md\n\n(empty)") {
		t.Fatalf("horizons must always render when memory is enabled:\n%s", missing)
	}
	if strings.Contains(missing, "## memory/daily/") {
		t.Fatalf("absent daily pages must not add sections:\n%s", missing)
	}
	if !strings.Contains(missing, "Capture as you go") {
		t.Fatalf("memory protocol should inject whenever memory is enabled:\n%s", missing)
	}

	disabled, err := prompt(context.Background(), root, "", "", "", nil, nil, false, visualize.SurfaceChat, now, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(disabled, "Capture as you go") {
		t.Fatalf("disabled memory must not inject the protocol:\n%s", disabled)
	}
}

func TestPromptCapsDailyMemoryAndKeepsStandingHorizons(t *testing.T) {
	root := t.TempDir()
	memoryRoot := t.TempDir()
	write(t, root, "AGENTS.md", "agents")
	longTerm := "# Long Term Memory\n\n" + strings.Repeat("l", 3000) + " long-tail"
	shortTerm := "# Short Term Memory\n\n" + strings.Repeat("s", 2000) + " short-tail"
	write(t, memoryRoot, "LONG_TERM.md", longTerm)
	write(t, memoryRoot, "SHORT_TERM.md", shortTerm)
	if err := os.MkdirAll(filepath.Join(memoryRoot, "daily"), 0o755); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 6, 10, 9, 0, 0, 0, time.UTC)
	today := now.Local().Format("2006-01-02")
	header := "---\ndate: " + today + "\ntype: daily\n---\n\n# Daily " + today
	recent := "* " + strings.Repeat("漢", 4_700) + "\n* Latest entry 🧠\n  Its continuation.\n\n## Open Loops"
	daily := header + "\n\n## Notes\n\n- " + strings.Repeat("earlier ", 26_000) + "\n\n  Earlier continuation.\n" + recent
	write(t, memoryRoot, "daily/"+today+".md", strings.ReplaceAll(daily, "\n", "\r\n"))

	got, err := prompt(context.Background(), root, "", memoryRoot, "", nil, nil, false, visualize.SurfaceChat, now, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(got, "Earlier continuation.") || strings.Contains(got, "earlier earlier") {
		t.Fatal("prompt contains the old entry or a detached continuation")
	}
	assertOrder(t, got, longTerm, shortTerm, "## memory/daily/"+today+".md\n\n"+header,
		"Earlier entries from today remain searchable via `memory_search`.", recent)
	_, excerpt, _ := strings.Cut(got, "## memory/daily/"+today+".md\n\n")
	excerpt, _, _ = strings.Cut(excerpt, "\n\nDate:")
	if !utf8.ValidString(excerpt) || utf8.RuneCountInString(excerpt) > 5_000 {
		t.Fatalf("daily excerpt has %d characters and valid UTF-8 = %v", utf8.RuneCountInString(excerpt), utf8.ValidString(excerpt))
	}
}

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
