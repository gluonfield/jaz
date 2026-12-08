package coordinator

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
	shared "github.com/gluonfield/jaz/protocol/prompt"
)

func TestStaticPrefixSurvivesTurnContextChanges(t *testing.T) {
	root, memory := t.TempDir(), t.TempDir()
	write(t, root, "AGENTS.md", "original standing rules")
	write(t, memory, "SHORT_TERM.md", "original memory")
	ctx := mcpsession.With(sessioncontext.WithSourceType(t.Context(), storage.SourceBot), "original-canvas")
	builder := NewBuilder(root, "", memory, nil)
	clock := time.Date(2026, 6, 2, 23, 59, 58, 0, time.FixedZone("BST", 3600))
	cwd := filepath.Join(root, "original")
	surface := string(shared.Canvas)
	want := shared.Prefix(shared.Bot, shared.Canvas, shared.ACP)
	sections, err := builder.turnContextAt(ctx, cwd, surface, clock)
	if err != nil {
		t.Fatal(err)
	}
	previous := sections.Text()
	for _, mutation := range []struct {
		name   string
		mutate func()
	}{
		{"clock tick", func() { clock = clock.Add(time.Second) }},
		{"local midnight", func() { clock = clock.Add(time.Second) }},
		{"UTC midnight", func() { clock = clock.Add(time.Hour) }},
		{"memory and character count", func() { write(t, memory, "SHORT_TERM.md", "edited memory with a different length") }},
		{"standing rules", func() { write(t, root, "AGENTS.md", "edited standing rules") }},
		{"worktree", func() { cwd = filepath.Join(root, ".worktrees", "edited") }},
		{"canvas path", func() { ctx = mcpsession.With(ctx, "edited-canvas") }},
		{"skills catalogue", func() {
			dir := filepath.Join(root, "skills", "fixture")
			if err := os.MkdirAll(dir, 0o700); err != nil {
				t.Fatal(err)
			}
			write(t, dir, "SKILL.md", "---\nname: fixture\ndescription: edit the catalogue\n---\nRead this.")
		}},
		{"connection", func() {
			builder.WithConnections(staticConnections{connections: []connections.AgentConnection{{ProviderName: "Fixture", Account: "new alias"}}})
		}},
		{"agents and device", func() {
			builder.WithAgents(staticAgentNames{names: []string{"codex"}})
			ctx = sessioncontext.WithClientPlatform(ctx, "mobile")
		}},
	} {
		t.Run(mutation.name, func(t *testing.T) {
			mutation.mutate()
			got, err := builder.ACPPromptForContext(ctx, surface)
			if err != nil || got != want {
				t.Fatalf("static prefix changed (%d vs %d bytes): %v", len(got), len(want), err)
			}
			sections, err := builder.turnContextAt(ctx, cwd, surface, clock)
			if err != nil || sections.Text() == previous {
				t.Fatalf("mutation failed to change real turn input: %v", err)
			}
			previous = sections.Text()
		})
	}
	cloud := builder.WithCloud(CloudScope{OrgID: "org", UserID: "user", BotID: "bot"})
	if got, err := cloud.ACPPromptForContext(ctx, surface); err != nil || got != want {
		t.Fatal("Cloud-backed Local ACP changed the shared prefix")
	}
	for _, field := range []string{"edited memory", "edited standing rules", "new alias", ".worktrees", t.TempDir()} {
		if strings.Contains(want, field) {
			t.Fatalf("static prefix contains %q", field)
		}
	}
	if thread, _ := builder.ACPPromptForContext(context.Background(), surface); thread == want {
		t.Fatal("thread role must select its own policy")
	}
	if chat, _ := builder.ACPPromptForContext(ctx, string(shared.Chat)); chat == want {
		t.Fatal("chat surface must select its own policy")
	}
}
