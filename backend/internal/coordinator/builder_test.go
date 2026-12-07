package coordinator

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/visualize"
)

func TestBuilderPicksUpEditsWithoutRestart(t *testing.T) {
	root := t.TempDir()
	builder := NewBuilder(root, filepath.Join(root, "workspaces", "default"), "", nil)

	prompt, err := builder.SystemPrompt()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, "## AGENTS.md\n\n(empty)") {
		t.Fatalf("empty root should render AGENTS.md as (empty):\n%s", prompt)
	}

	// Files created after the builder exists must appear on the next call.
	write(t, root, "AGENTS.md", "be kind")
	skillDir := filepath.Join(root, "skills", "deploy")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, skillDir, "SKILL.md", "---\nname: deploy\ndescription: ship it\n---\nsteps")
	localSkillDir := filepath.Join(root, "workspaces", "default", ".codex", "skills", "test-local")
	if err := os.MkdirAll(localSkillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, localSkillDir, "SKILL.md", "---\nname: test-local\ndescription: local task\n---\nsteps")

	prompt, err = builder.SystemPrompt()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, "be kind") {
		t.Fatalf("AGENTS.md edit not picked up:\n%s", prompt)
	}
	if !strings.Contains(prompt, "<name>deploy</name>") {
		t.Fatalf("new skill not picked up:\n%s", prompt)
	}
	if !strings.Contains(prompt, "<name>test-local</name>") {
		t.Fatalf("local skill not picked up:\n%s", prompt)
	}
	skillsPrompt, err := builder.SkillsPrompt()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(skillsPrompt, "<name>deploy</name>") || !strings.Contains(skillsPrompt, "<name>test-local</name>") {
		t.Fatal("skills prompt missing new skill")
	}

	// And edits to existing files replace the old content.
	write(t, root, "AGENTS.md", "be bold")
	prompt, err = builder.SystemPrompt()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, "be bold") || strings.Contains(prompt, "be kind") {
		t.Fatalf("AGENTS.md rewrite not picked up:\n%s", prompt)
	}
}

func TestBuilderReturnsPromptReadErrors(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "AGENTS.md"), 0o755); err != nil {
		t.Fatal(err)
	}

	_, err := NewBuilder(root, "", "", nil).SystemPrompt()
	if err == nil {
		t.Fatal("expected prompt read error")
	}
}

// The ACP prompt extends the agent's own system prompt, so it must carry the
// user's rules, memory, and skills — but never the coordinator identity or
// persona files.
func TestBuilderACPPrompt(t *testing.T) {
	root := t.TempDir()
	memoryRoot := t.TempDir()
	write(t, root, "AGENTS.md", "save durable facts with jazmem")
	write(t, memoryRoot, "LONG_TERM.md", "- Goal: $5m.")
	skillDir := filepath.Join(root, "skills", "deploy")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, skillDir, "SKILL.md", "---\nname: deploy\ndescription: ship it\n---\nsteps")

	cwd := filepath.Join(root, ".worktrees", "agent-task")
	localSkillDir := filepath.Join(cwd, ".agents", "skills", "local")
	if err := os.MkdirAll(localSkillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, localSkillDir, "SKILL.md", "---\nname: local\ndescription: cwd skill\n---\nsteps")
	prompt, err := NewBuilder(root, "", memoryRoot, func() bool { return true }).WithAgents(staticAgentNames{names: []string{"codex"}}).ACPPrompt(cwd)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"Structured plan updates are user-visible live progress, even outside Plan mode.",
		"Date: ",
		"Time: ",
		"Timezone: ",
		"Weekday: ",
		"Now: ",
		"Current working directory: " + cwd,
		"## Runtime paths",
		filepath.Join(root, "workspaces", "default", ".worktrees"),
		"## AGENTS.md",
		"save durable facts with jazmem",
		"separate Jaz agent session using one of: `codex`",
		"## memory/LONG_TERM.md",
		"- Goal: $5m.",
		"<name>deploy</name>",
		"<location>" + filepath.Join(skillDir, "SKILL.md") + "</location>",
		"<name>local</name>",
		"<location>" + filepath.Join(localSkillDir, "SKILL.md") + "</location>",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("acp prompt missing %q:\n%s", want, prompt)
		}
	}
	if strings.Contains(prompt, "Session context") {
		t.Fatalf("acp prompt should not spend tokens on a session context heading:\n%s", prompt)
	}
	if strings.Contains(prompt, "You are Jaz") {
		t.Fatalf("acp prompt must not contain the coordinator identity:\n%s", prompt)
	}
	mobilePrompt, err := NewBuilder(root, "", memoryRoot, func() bool { return true }).WithAgents(staticAgentNames{names: []string{"codex"}}).ACPPromptForContext(sessioncontext.WithClientPlatform(context.Background(), "mobile"), cwd, string(visualize.SurfaceChat))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(mobilePrompt, "Device: Mobile") {
		t.Fatalf("mobile acp prompt missing device line:\n%s", mobilePrompt)
	}

	disabled, err := NewBuilder(root, "", memoryRoot, func() bool { return false }).ACPPrompt(cwd)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(disabled, "## memory/") {
		t.Fatalf("disabled memory must not be injected:\n%s", disabled)
	}

	empty, err := NewBuilder(t.TempDir(), "", "", nil).ACPPrompt("")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(empty, "## AGENTS.md\n\n(empty)") || strings.Contains(empty, "## SOUL.md") {
		t.Fatalf("empty root must still render the platform with (empty) AGENTS.md and no SOUL.md:\n%s", empty)
	}
}

func TestBuilderSkipsMemoryWhenDisabled(t *testing.T) {
	root := t.TempDir()
	memoryRoot := t.TempDir()
	if err := os.WriteFile(filepath.Join(memoryRoot, "LONG_TERM.md"), []byte("# Long Term Memory\n\n- Goal: $5m."), 0o644); err != nil {
		t.Fatal(err)
	}

	enabled, err := NewBuilder(root, "", memoryRoot, func() bool { return true }).SystemPrompt()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(enabled, "## memory/LONG_TERM.md") {
		t.Fatalf("enabled builder should inject memory:\n%s", enabled)
	}

	disabled, err := NewBuilder(root, "", memoryRoot, func() bool { return false }).SystemPrompt()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(disabled, "## memory/") {
		t.Fatalf("disabled builder must not inject memory:\n%s", disabled)
	}
}

func TestBuilderBrowserPromptFollowsSetting(t *testing.T) {
	enabled := false
	builder := NewBuilder(t.TempDir(), "", "", nil).WithBrowserEnabled(func() bool { return enabled })
	disabled, err := builder.ACPPrompt("")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(disabled, "## Browser tools") {
		t.Fatalf("disabled browser prompt leaked into system prompt:\n%s", disabled)
	}

	enabled = true
	prompt, err := builder.ACPPrompt("")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, "## Browser tools\n\nJaz has an integrated browser") {
		t.Fatalf("enabled browser prompt missing from system prompt:\n%s", prompt)
	}
}

func TestBuilderIncludesConnections(t *testing.T) {
	builder := NewBuilder(t.TempDir(), "", t.TempDir(), func() bool { return true }).WithConnections(staticConnections{connections: []connections.AgentConnection{{
		ProviderName: "WhatsApp",
		Account:      "personal (+447700900123)",
		RelevantPaths: []connections.AgentPath{{
			Path:        "sources/chat/whatsapp/447700900123/contacts.md",
			Kind:        connections.AgentPathKindMemoryPage,
			Explanation: "Clean contacts.",
		}},
	}}})
	prompt, err := builder.ACPPrompt("")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"## connections",
		"WhatsApp: personal (+447700900123)",
		"`sources/chat/whatsapp/447700900123/contacts.md` (memory_page)",
		"Clean contacts.",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt missing connection detail %q:\n%s", want, prompt)
		}
	}
}

func TestBuilderSkipsConnectionsWhenMemoryDisabled(t *testing.T) {
	builder := NewBuilder(t.TempDir(), "", t.TempDir(), func() bool { return false }).WithConnections(staticConnections{connections: []connections.AgentConnection{{
		ProviderName: "WhatsApp",
		Account:      "personal (+447700900123)",
		RelevantPaths: []connections.AgentPath{{
			Path:        "sources/chat/whatsapp/447700900123/contacts.md",
			Kind:        connections.AgentPathKindMemoryPage,
			Explanation: "Clean contacts.",
		}},
	}}})
	prompt, err := builder.ACPPrompt("")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(prompt, "Connected accounts") || strings.Contains(prompt, "sources/chat/whatsapp") {
		t.Fatalf("disabled memory must omit memory-backed connection hints:\n%s", prompt)
	}
}

func TestBuilderOmitsDelegationWhenAgentNamesFail(t *testing.T) {
	builder := NewBuilder(t.TempDir(), "", "", nil).WithAgents(failingAgentNames{})
	prompt, err := builder.ACPPrompt("")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(prompt, "## Agent delegation") {
		t.Fatalf("prompt should omit best-effort delegation context after agent-name failure:\n%s", prompt)
	}
}

type staticConnections struct {
	connections []connections.AgentConnection
}

func (s staticConnections) AgentConnections(context.Context) ([]connections.AgentConnection, error) {
	return s.connections, nil
}

type staticAgentNames struct {
	names []string
}

func (s staticAgentNames) EnabledAgentNames() ([]string, error) {
	return s.names, nil
}

type failingAgentNames struct{}

func (failingAgentNames) EnabledAgentNames() ([]string, error) {
	return nil, errors.New("agent settings unavailable")
}

func TestBuilderCanvasPromptNamesTheThreadsBoard(t *testing.T) {
	root := t.TempDir()
	builder := NewBuilder(root, "", t.TempDir(), func() bool { return false })
	prompt, err := builder.ACPPromptForContext(mcpsession.With(context.Background(), "thread-1"), root, string(visualize.SurfaceCanvas))
	if err != nil {
		t.Fatal(err)
	}
	board := filepath.Join(root, "canvases", "thread-1", "canvas.json")
	if !strings.Contains(prompt, "## Canvas") || !strings.Contains(prompt, board) {
		t.Fatalf("canvas prompt should name %s:\n%s", board, prompt)
	}
	if strings.Contains(prompt, "show_artifact") {
		t.Fatal("a canvas thread has no transcript for inline artifacts")
	}
	if _, err := builder.ACPPromptForContext(context.Background(), root, string(visualize.SurfaceCanvas)); err == nil {
		t.Fatal("a canvas prompt without a session id must fail rather than name a shared board")
	}
}

type memoryInstructionStore struct {
	docs map[instructions.Key]instructions.Document
}

func (m *memoryInstructionStore) Get(_ context.Context, key instructions.Key) (instructions.Document, error) {
	if doc, ok := m.docs[key]; ok {
		return doc, nil
	}
	return instructions.Document{Key: key}, nil
}

func (m *memoryInstructionStore) Save(_ context.Context, key instructions.Key, content, expectedVersion string) (instructions.Document, error) {
	cur := m.docs[key]
	if cur.Version != expectedVersion {
		return cur, instructions.ErrConflict
	}
	doc := instructions.Document{Key: key, Content: content, Version: instructions.Digest([]byte(content))}
	m.docs[key] = doc
	return doc, nil
}

func TestBuilderWithInstructionsAndCloudPromptMode(t *testing.T) {
	store := &memoryInstructionStore{
		docs: map[instructions.Key]instructions.Document{
			{OrgID: "org-1", Scope: instructions.ScopeOrg, ScopeID: "org-1", Kind: instructions.KindAgents}:     {Content: "Org rule: never leak customer data."},
			{OrgID: "org-1", Scope: instructions.ScopeSpace, ScopeID: "space-9", Kind: instructions.KindAgents}: {Content: "Space rule: cite tender clauses."},
			{OrgID: "org-1", Scope: instructions.ScopeUser, ScopeID: "user-42", Kind: instructions.KindAgents}:  {Content: "User rule: keep replies concise."},
			{OrgID: "org-1", Scope: instructions.ScopeBot, ScopeID: "bot-7", Kind: instructions.KindBots}:       {Content: "Coordinate specialist workers."},
		},
	}

	builder := NewBuilder("", "/workspace", "", nil).
		WithInstructions(store).
		WithCloud(CloudScope{OrgID: "org-1", UserID: "user-42"})

	prompt, err := builder.ACPPromptForContext(sessioncontext.WithSpaceID(context.Background(), "space-9"), "/workspace", string(visualize.SurfaceChat))
	if err != nil {
		t.Fatal(err)
	}
	assertOrder(t, prompt,
		"## Instructions",
		"`instruction_get`",
		"`instruction_update`",
		"`instruction_propose`",
		"## Org AGENTS.md\n\nOrg rule: never leak customer data.",
		"## AGENTS.md\n\nUser rule: keep replies concise.",
		"## Project",
		"`read_project_file`",
		"### Project instructions\n\nSpace rule: cite tender clauses.",
		"### Project memory\n\n(empty)",
		"Current working directory: /workspace",
	)
	for _, reject := range []string{"## Runtime paths", "~/.jaz/workspaces/default", "## SOUL.md", "Project memory lives at"} {
		if strings.Contains(prompt, reject) {
			t.Fatalf("cloud prompt must not contain %q:\n%s", reject, prompt)
		}
	}

	botCtx := sessioncontext.WithSourceType(WithCloudScope(context.Background(), CloudScope{BotID: "bot-7"}), storage.SourceBot)
	botPrompt, err := builder.ACPPromptForContext(botCtx, "/workspace", string(visualize.SurfaceChat))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"## Org AGENTS.md\n\nOrg rule: never leak customer data.",
		"## BOTS.md",
		"Read with `instruction_get` and save lasting bot coordination policy with `instruction_update`",
		"Coordinate specialist workers.",
	} {
		if !strings.Contains(botPrompt, want) {
			t.Fatalf("cloud bot prompt missing %q:\n%s", want, botPrompt)
		}
	}
	if strings.Contains(botPrompt, "/BOTS.md") {
		t.Fatalf("cloud bot prompt must not reference local disk BOTS.md path:\n%s", botPrompt)
	}

	if _, err := NewBuilder("", "/workspace", "", nil).WithCloud(CloudScope{OrgID: "org-1"}).ACPPrompt("/workspace"); err == nil {
		t.Fatal("cloud mode without an instructions store must fail fast")
	}
}

func TestBuilderLoadsLocalProjectSection(t *testing.T) {
	root := t.TempDir()
	ctx := context.Background()
	service := projects.New(runtimefiles.New(root), nil, sessionevents.New())
	project, err := service.Create(t.Context(), projects.Project{Name: "Tenders"})
	if err != nil {
		t.Fatal(err)
	}
	store := instructions.NewLocalFSStore(root, instructions.WithProjectHomeResolver(service.Dir))
	key := instructions.Key{Scope: instructions.ScopeSpace, ScopeID: project.ID, Kind: instructions.KindAgents}
	if _, err := store.Save(ctx, key, "Cite tender clauses.", ""); err != nil {
		t.Fatal(err)
	}
	key.Kind = instructions.KindShortTerm
	if _, err := store.Save(ctx, key, "Bid due Friday.", ""); err != nil {
		t.Fatal(err)
	}
	builder := NewBuilder(root, "", "", nil).WithInstructions(store)

	prompt, err := builder.ACPPromptForContext(sessioncontext.WithSpaceID(ctx, project.ID), "/work", string(visualize.SurfaceChat))
	if err != nil {
		t.Fatal(err)
	}
	assertOrder(t, prompt,
		"## AGENTS.md",
		"## Project",
		"`search_project_files`",
		"### Project instructions\n\nCite tender clauses.",
		"### Project memory\n\nBid due Friday.",
		"Project memory lives at "+filepath.Join(root, "projects", project.ID, "SHORT_TERM.md"),
	)

	gone, err := builder.ACPPromptForContext(sessioncontext.WithSpaceID(ctx, "prj_0123456789abcdef"), "/work", string(visualize.SurfaceChat))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(gone, "## Project") {
		t.Fatalf("a deleted project must add no section:\n%s", gone)
	}
}
