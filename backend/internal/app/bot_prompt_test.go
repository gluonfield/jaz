package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func TestBotDelegationPromptsAndIdentityRefresh(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	create := func(title, source, owner, parent string) storage.Session {
		t.Helper()
		thread, err := store.CreateSession(storage.CreateSession{
			Title: title, SourceType: source, SourceID: owner, ParentID: parent,
			RuntimeRef: &storage.RuntimeRef{Agent: acp.AgentCodex, SessionID: "native-" + title},
		})
		if err != nil {
			t.Fatal(err)
		}
		return thread
	}
	bot := create("Scout", storage.SourceBot, "", "")
	root := t.TempDir()
	home := t.TempDir()
	bot.RuntimeRef.Cwd = home
	if err := store.SaveSession(bot); err != nil {
		t.Fatal(err)
	}
	for path, content := range map[string]string{
		filepath.Join(root, "AGENTS.md"): "Shared personal rules.",
		filepath.Join(root, "BOTS.md"):   "Global bot-only policy.",
		filepath.Join(home, "MEMORY.md"): "Use the north tunnel.",
		filepath.Join(home, "BOTS.md"):   "This bot coordinates; delegate every engineering task.\nFollow robotics research.",
	} {
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.SaveBot(storage.BotRecord{ThreadID: bot.ID, Kind: bots.KindBot}); err != nil {
		t.Fatal(err)
	}
	group := create("Launch", storage.SourceBot, "", "")
	if err := store.SaveBot(storage.BotRecord{ThreadID: group.ID, Kind: bots.KindGroup, Members: []string{bot.ID}}); err != nil {
		t.Fatal(err)
	}
	seat := create("Group seat", storage.SourceBotMember, bot.ID, "")
	if err := store.SaveMembership(storage.BotMembership{GroupID: group.ID, BotID: bot.ID, ThreadID: seat.ID}); err != nil {
		t.Fatal(err)
	}
	threads := []storage.Session{bot, seat, create("Ordinary", "", "", ""), create("Implementation", storage.SourceBotWorker, bot.ID, seat.ID), create("Routine", storage.SourceLoopRun, "", bot.ID)}
	builder := coordinator.NewBuilder(root, "", "", nil)
	cfg, err := NewACPConfig(Config{}, store, "", builder, nil, nil, nil, nil, nil, nil, nil, plugins.New(runtimefiles.New(root)), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Scout", "Reviewer"} {
		bot.Title = name
		if err := store.SaveSession(bot); err != nil {
			t.Fatal(err)
		}
		for _, original := range threads {
			t.Run(name+"/"+original.Title, func(t *testing.T) {
				thread, err := store.LoadSession(original.ID)
				if err != nil {
					t.Fatal(err)
				}
				modules, err := cfg.RuntimeContext(thread, "")
				if err != nil {
					t.Fatal(err)
				}
				notes, version := cfg.TurnNote(thread)
				note := notes.Text()
				scope := sessioncontext.WithSourceType(t.Context(), thread.SourceType)
				platform := cfg.SystemPrompt.PrefixForContext(scope, "chat", prompt.ACP)
				context, err := cfg.TurnContext(scope, "", "chat")
				if err != nil {
					t.Fatal(err)
				}
				identity := modules.Text()
				prompt := platform + "\n" + context.Text() + "\n" + identity
				if strings.Contains(prompt, "Global bot-only policy.") || strings.Contains(prompt, "BOTS.md") || strings.Contains(prompt, "MEMORY.md") {
					t.Fatal("global rules or legacy filenames in prompt")
				}
				private := thread.SourceType == storage.SourceBot
				group := thread.SourceType == storage.SourceBotMember
				for marker, want := range map[string]bool{
					"This bot coordinates; delegate every engineering task.": private || group,
					"bot_document_get":           private || group,
					"loop_create":                private,
					"### Implementation threads": private,
					"[@Name]":                    group,
					"message_bot":                private || group,
					"Report missing decisions":   thread.SourceType == storage.SourceBotWorker,
				} {
					if strings.Contains(prompt, marker) != want {
						t.Fatalf("source %q: expected %q present=%t", thread.SourceType, marker, want)
					}
				}
				if thread.SourceType == storage.SourceBotWorker {
					if !strings.Contains(identity, "Use the north tunnel.") || !strings.Contains(note, identity) || version == "" || strings.Contains(note, "<bot_instructions>") {
						t.Fatal("worker must receive the owner's knowledge without coordinator instructions")
					}
					return
				}
				if !private && !group {
					if len(modules) != 0 || note != "" || version != "" {
						t.Fatalf("ordinary thread received bot instructions: %q, %q, %q", modules, note, version)
					}
					return
				}
				for _, want := range []string{
					"You are " + name + ", a Jaz bot",
					"worktree: true",
					"bot_document_update",
					"### Task tool lifecycle",
					"ask_user with task",
					"Follow robotics research.",
				} {
					if strings.Count(prompt, want) != 1 {
						t.Fatalf("assembled prompt must contain %q once: %q", want, prompt)
					}
				}
				if !strings.Contains(note, identity+"\n</bot_instructions>") {
					t.Fatalf("identity refresh did not deliver the current assembled prompt once: %q", note)
				}
				for _, rule := range []string{
					"Never take an irreversible action, including sending email or messages, without the user's explicit consent for that specific action.",
					"the exact message content, recipients and attachments. Wait for approval before acting.",
					"Prior explicit authorization remains valid only within its approved scope; do not ask again while it still applies.",
					"Changes to the action, message content, recipients or attachments require fresh approval.",
				} {
					if strings.Count(prompt, rule) != 1 || strings.Contains(note, rule) {
						t.Fatalf("consent must live in the static platform policy: %q", rule)
					}
				}
				if strings.Contains(prompt, "Ask first only before") || strings.Contains(note, "sending as the user") {
					t.Fatal("assembled bot prompt or refresh retained the old consent exception")
				}
				started := time.Now().UTC()
				if err := store.StartSessionTurn(thread.ID, storage.Turn{StartedAt: started, PromptDigest: version, Prompt: &storage.TurnPrompt{Message: "Review the returned evidence"}}); err != nil {
					t.Fatal(err)
				}
				for _, state := range []storage.PromptState{storage.PromptSending, storage.PromptConfirmed} {
					if err := store.SetTurnPromptState(thread.ID, thread.RuntimeRef.SessionID, started, state); err != nil {
						t.Fatal(err)
					}
				}
				if err := store.FinishSessionTurn(thread.ID, storage.StatusIdle, "", time.Now().UTC(), nil); err != nil {
					t.Fatal(err)
				}
				thread, err = store.LoadSession(thread.ID)
				if err != nil {
					t.Fatal(err)
				}
				if again, held := cfg.TurnNote(thread); len(again) != 0 || held != version {
					t.Fatalf("successful delivery repeated the identity or changed its digest: %q, %q", again, held)
				}
			})
		}
		bot, err = store.LoadSession(bot.ID)
		if err != nil {
			t.Fatal(err)
		}
	}
}
