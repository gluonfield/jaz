package coordinator

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/protocol/prompt"
)

func TestSystemPromptEndToEnd(t *testing.T) {
	root := t.TempDir()
	memoryRoot := t.TempDir()
	write(t, root, "AGENTS.md", "always cite sources")
	write(t, root, "INTERNAL.md", "collapse stale layers")
	write(t, memoryRoot, "LONG_TERM.md", "- Goal: $5m through agent products.")
	write(t, memoryRoot, "SHORT_TERM.md", "- Focus: jaz memory system.")
	skillDir := filepath.Join(root, "skills", "deploy")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, skillDir, "SKILL.md", "---\nname: deploy\ndescription: ship & verify\n---\nsteps")

	builder := NewBuilder(root, filepath.Join(root, "workspaces", "default"), memoryRoot, func() bool { return true }).
		WithAgents(staticAgentNames{names: []string{"codex", "claude"}}).
		WithBrowserEnabled(func() bool { return true })
	cwd := filepath.Join(root, "workspaces", "default", ".worktrees", "agent-task")
	now := time.Now()
	chat, err := builder.turnContextAt(t.Context(), cwd, string(prompt.Chat), now)
	if err != nil {
		t.Fatal(err)
	}
	board, err := builder.turnContextAt(t.Context(), cwd, string(prompt.Widget), now)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(chat, board) {
		t.Fatal("switching to Board should keep the same turn context")
	}
	for _, surface := range []prompt.Surface{prompt.Chat, prompt.Widget} {
		if got := builder.PrefixForContext(t.Context(), string(surface), prompt.ACP); got != prompt.Prefix(prompt.Thread, surface, prompt.ACP) {
			t.Fatalf("wrong static ACP policy for %s", surface)
		}
	}
	context := chat.Text()
	assertOrder(t, context,
		"## Personal Instructions\n\nalways cite sources",
		"one of: `codex`, `claude`",
		"## Browser tools",
		"Jaz has an integrated browser exposed through the Jaztools `browser_*` tools.",
		"## Skills",
		"<name>deploy</name>",
		"<description>ship &amp; verify</description>",
		"## memory",
		"Capture as you go",
		"current size is 27/5,000 characters",
		"## memory/LONG_TERM.md\n\n- Goal: $5m through agent products.",
		"## memory/SHORT_TERM.md\n\n- Focus: jaz memory system.",
		"Current working directory: "+cwd,
	)
	for marker, want := range map[string]int{
		"## Jaz platform":          0,
		"<available_skills>":       1,
		"</available_skills>":      1,
		"## Skills":                1,
		"Date: ":                   1,
		"Time: ":                   1,
		"Timezone: ":               1,
		"Weekday: ":                1,
		"Now: ":                    1,
		"## Personal Instructions": 1,
		"## SOUL.md":               0,
		"INTERNAL.md":              0,
		"collapse stale layers":    0,
		"Capture as you go":        1,
	} {
		if got := strings.Count(context, marker); got != want {
			t.Fatalf("%q must appear exactly %d time(s), got %d:\n%s", marker, want, got, context)
		}
	}

	disabled, err := NewBuilder(root, "", memoryRoot, func() bool { return false }).TurnContext(t.Context(), cwd, string(prompt.Chat))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(disabled.Text(), "## memory") || !strings.Contains(disabled.Text(), "<name>deploy</name>") {
		t.Fatal("disabling memory must leave the skill catalogue intact")
	}
}
