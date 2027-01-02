package jazplatform

import (
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/connections"
)

func renderContext(t *testing.T, data Data) string {
	t.Helper()
	sections, err := RenderContext(data)
	if err != nil {
		t.Fatal(err)
	}
	return normalizeNewlines(sections.Text())
}

func TestRenderLocalContext(t *testing.T) {
	prompt := renderContext(t, Data{
		Agents:     "agents",
		AgentNames: []string{"codex", "claude"},
		Date:       "June 16, 2026",
		Time:       "12:34:56 BST",
		Timezone:   "BST (UTC+01:00)",
		Weekday:    "Tuesday",
		Human:      "Tuesday, June 16, 2026 at 12:34:56 BST",
		Cwd:        "/tmp/jaz/workspaces/default/.worktrees/task",
		RuntimePaths: RuntimePaths{
			Root:             "/tmp/jaz",
			SkillsPath:       "/tmp/jaz/skills",
			SessionsPath:     "/tmp/jaz/sessions",
			DefaultWorkspace: "/tmp/jaz/workspaces/default",
			WorktreesPath:    "/tmp/jaz/workspaces/default/.worktrees",
		},
		BrowserEnabled: true,
		Memory: &MemoryData{
			LongTerm:            "- Goal: $5m.",
			ShortTerm:           "- Focus: jaz memory.",
			ShortTermCharacters: 20,
			TodayName:           "daily/2026-06-11.md",
			Today:               "- shipped templates",
		},
		Connections: []connections.AgentConnection{{
			ProviderName: "Telegram",
			Account:      "personal (42)",
			RelevantPaths: []connections.AgentPath{{
				Path:        "sources/chat/telegram/42/contacts.md",
				Kind:        connections.AgentPathKindMemoryPage,
				Explanation: "Clean contact index.",
			}, {
				Path:        "sources/chat/telegram/42/conversations/",
				Kind:        connections.AgentPathKindMemoryPrefix,
				Explanation: "Materialized chat days.",
			}},
		}},
		Skills: "skills-block",
	})
	assertOrder(t, prompt,
		"## Runtime paths",
		"/tmp/jaz: runtime state",
		"/tmp/jaz/workspaces/default/.worktrees: ACP worktrees.",
		"Jaz stores Personal Instructions in its database",
		"durable user rules",
		"Requests to build or change Jaz",
		"## Personal Instructions\n\nagents",
		"## connections",
		"Connected accounts and their agent-relevant memory paths",
		"Telegram: personal (42)",
		"`sources/chat/telegram/42/contacts.md` (memory_page)",
		"`sources/chat/telegram/42/conversations/` (memory_prefix)",
		"one of: `codex`, `claude`",
		"## Browser tools",
		"Jaz has an integrated browser exposed through the Jaztools `browser_*` tools.",
		"Start with `browser_navigate` and `browser_read_page`",
		"Do not locate or launch Chrome/Chromium binaries",
		"unless the user explicitly requests it or an existing repository test requires it",
		"check `browser_status` and report the blocker",
		"skills-block",
		"## memory",
		"broad context from the user's past behavior",
		"start from the user's question",
		"available memory search tool",
		"Capture as you go",
		"current size is 20/5,000 characters",
		"## memory/LONG_TERM.md\n\n- Goal: $5m.",
		"## memory/SHORT_TERM.md\n\n- Focus: jaz memory.",
		"## memory/daily/2026-06-11.md\n\n- shipped templates",
	)
	for _, reject := range []string{
		"## AGENTS.md", "## Jaz platform", "You are Jaz",
		"## Protected provider data",
		"integration_oauth_tokens",
		"token_json",
		"Do not inspect raw provider archives",
		"SOUL.md",
	} {
		if strings.Contains(prompt, reject) {
			t.Fatalf("unexpected context content %q:\n%s", reject, prompt)
		}
	}
}

func TestRenderOmitsBrowserPolicyWhenDisabled(t *testing.T) {
	prompt := renderContext(t, testData("agents"))
	for _, reject := range []string{"## Browser tools", "Jaz has an integrated browser", "`browser_*`", "browser or extension interaction"} {
		if strings.Contains(prompt, reject) {
			t.Fatalf("disabled browser tools must omit %q:\n%s", reject, prompt)
		}
	}
}

func TestRenderMemoryStates(t *testing.T) {
	disabled := renderContext(t, testData("agents"))
	if strings.Contains(disabled, "## memory") || strings.Contains(disabled, "Capture as you go") {
		t.Fatalf("nil memory must omit the memory block:\n%s", disabled)
	}
	if !strings.Contains(disabled, "## Personal Instructions") || strings.Contains(disabled, "## SOUL.md") {
		t.Fatalf("Personal Instructions must render and SOUL.md must be omitted:\n%s", disabled)
	}

	freshData := testData("(empty)")
	freshData.Memory = &MemoryData{LongTerm: "(empty)", ShortTerm: "(empty)"}
	fresh := renderContext(t, freshData)
	assertOrder(t, fresh, "Capture as you go", "## memory/LONG_TERM.md\n\n(empty)", "## memory/SHORT_TERM.md\n\n(empty)")
	if strings.Contains(fresh, "## memory/daily/") {
		t.Fatalf("no daily content means no daily sections:\n%s", fresh)
	}
}

func TestRenderStandaloneModules(t *testing.T) {
	connectionsPrompt, err := renderPromptModule("connections", []connections.AgentConnection{{
		ProviderName: "WhatsApp",
		Account:      "personal (+447700900123)",
		RelevantPaths: []connections.AgentPath{{
			Path:        "sources/chat/whatsapp/447700900123/contacts.md",
			Kind:        connections.AgentPathKindMemoryPage,
			Explanation: "Clean contacts.",
		}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"## connections", "`plugins_search`", "available memory search tool", "WhatsApp: personal", "`sources/chat/whatsapp/447700900123/contacts.md` (memory_page)", "Clean contacts."} {
		if !strings.Contains(connectionsPrompt, want) {
			t.Fatalf("connections prompt missing %q:\n%s", want, connectionsPrompt)
		}
	}
	if empty, err := renderPromptModule("connections", nil); err != nil || !strings.Contains(empty, "`plugins_search`") || strings.Contains(empty, "Connected accounts") {
		t.Fatalf("empty connections = %q err=%v", empty, err)
	}

	memory, err := renderPromptModule("memory", &MemoryData{Root: "/tmp/jaz/memory", LongTerm: "- long", ShortTerm: "- short", ShortTermCharacters: 7})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"## memory", "current size is 7/5,000 characters", "## memory/LONG_TERM.md\n\n- long", "## memory/SHORT_TERM.md\n\n- short"} {
		if !strings.Contains(memory, want) {
			t.Fatalf("memory prompt missing %q:\n%s", want, memory)
		}
	}
	if empty, err := renderPromptModule("memory", (*MemoryData)(nil)); err != nil || empty != "" {
		t.Fatalf("empty memory = %q err=%v", empty, err)
	}
}

func TestRenderCloudPromptModeUsesMCPInstructions(t *testing.T) {
	data := Data{
		Agents: "User standing rule",
		Cloud: &CloudInstructions{
			HasOrg:    true,
			OrgAgents: "Org compliance rule",
		},
		Project:  &ProjectData{Instructions: "Project tender rule", Memory: "Bid due Friday"},
		Date:     "June 16, 2026",
		Time:     "12:34:56 BST",
		Timezone: "BST (UTC+01:00)",
		Weekday:  "Tuesday",
		Human:    "Tuesday, June 16, 2026 at 12:34:56 BST",
		Cwd:      "/workspace",
	}
	prompt := renderContext(t, data)
	assertOrder(t, prompt,
		"## Instructions",
		"`instruction_get`",
		"`instruction_update`",
		"Update Personal Instructions",
		"Project `AGENTS.md`",
		"`instruction_propose`",
		"## Org AGENTS.md\n\nOrg compliance rule",
		"## Personal Instructions\n\nUser standing rule",
		"## Project",
		"### Project instructions\n\nProject tender rule",
		"### Project memory\n\nBid due Friday",
	)
	if strings.Contains(prompt, "## Runtime paths") || strings.Contains(prompt, "SOUL.md") {
		t.Fatalf("cloud prompt must omit local Runtime paths and SOUL.md:\n%s", prompt)
	}

}

func testData(agents string) Data {
	return Data{
		Agents:     agents,
		AgentNames: []string{"codex"},
		Date:       "June 16, 2026",
		Time:       "12:34:56 BST",
		Timezone:   "BST (UTC+01:00)",
		Weekday:    "Tuesday",
		Human:      "Tuesday, June 16, 2026 at 12:34:56 BST",
		Cwd:        "/tmp/jaz/workspaces/default",
		RuntimePaths: RuntimePaths{
			Root:             "/tmp/jaz",
			SkillsPath:       "/tmp/jaz/skills",
			SessionsPath:     "/tmp/jaz/sessions",
			DefaultWorkspace: "/tmp/jaz/workspaces/default",
			WorktreesPath:    "/tmp/jaz/workspaces/default/.worktrees",
		},
	}
}

func assertOrder(t *testing.T, value string, parts ...string) {
	t.Helper()
	value = normalizeNewlines(value)
	offset := 0
	for _, part := range parts {
		i := strings.Index(value[offset:], part)
		if i < 0 {
			t.Fatalf("missing %q in:\n%s", part, value)
		}
		offset += i + len(part)
	}
}

func normalizeNewlines(value string) string {
	return strings.ReplaceAll(value, "\r\n", "\n")
}
