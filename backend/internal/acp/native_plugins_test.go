package acp_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/skills"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestNativePluginOwnershipAcrossNewAndRestore(t *testing.T) {
	for _, target := range []struct {
		agent   string
		managed bool
	}{
		{acp.AgentClaude, true},
		{acp.AgentClaude, false},
		{acp.AgentKimi, false},
	} {
		t.Run(target.agent+"/managed="+strconv.FormatBool(target.managed), func(t *testing.T) {
			root := t.TempDir()
			files := map[string]string{
				"plugins/alpha/plugin.json":              `{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"alpha"}`,
				"plugins/alpha/skills/native/SKILL.md":   "---\nname: native\ndescription: Native-owned skill\n---\nRead the original skill.\n",
				"work/.agents/skills/query/SKILL.md":     "---\nname: alpha:query\ndescription: Workspace skill with a native name\n---\nKeep the workspace path in Jaz.\n",
				"plugins/alpha/skills/query/SKILL.md":    "---\nname: query\ndescription: Native default skill\n---\nRead the original skill.\n",
				"plugins/beta/.codex-plugin/plugin.json": `{"name":"beta","skills":"./extra"}`,
				"plugins/beta/extra/only/SKILL.md":       "---\nname: only\ndescription: Codex extra skill\n---\nKeep this in the Jaz catalogue.\n",
				"skills/plain/SKILL.md":                  "---\nname: plain\ndescription: Standalone skill\n---\nKeep this in the Jaz catalogue.\n",
			}
			for _, name := range []string{"broken-json", "broken-name", "broken-file"} {
				files["plugins/"+name+"/plugin.json"] = `{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"` + name + `"}`
				files["plugins/"+name+"/skills/query/SKILL.md"] = "---\nname: query\ndescription: Skill retained after native loading fails\n---\nUse the original skill path.\n"
			}
			files["plugins/broken-json/.claude-plugin/plugin.json"] = "{invalid"
			files["plugins/broken-name/.claude-plugin/plugin.json"] = `{"name":"different"}`

			for path, body := range files {
				path = filepath.Join(root, filepath.FromSlash(path))
				if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(body), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.MkdirAll(filepath.Join(root, "plugins", "broken-file", ".claude-plugin", "plugin.json"), 0700); err != nil {
				t.Fatal(err)
			}

			store, err := sqlitestore.New(root)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = store.Close() })
			installed := plugins.New(runtimefiles.New(root))
			workspace := filepath.Join(root, "work")
			requests := filepath.Join(root, "requests.jsonl")
			newManager := func() *acp.Manager {
				return newFakeNamedAgentManagerWithOptions(t, store, root, target.agent, map[string]string{"JAZ_FAKE_ACP_RESUME": "1", "JAZ_FAKE_ACP_REQUEST_LOG": requests}, "", "", func(cfg *acp.Config) {
					cfg.ClaudePlugins = installed.ClaudePlugins
					cfg.Workspace = workspace
					builder := coordinator.NewBuilder(root, workspace, "", nil)
					cfg.SystemPrompt = builder
					cfg.TurnContext = builder.TurnContext
					if target.managed {
						agent := cfg.Agents[target.agent]
						agent.ManagedAdapter = acp.AgentClaude
						agent.Command = ""
						agent.Args = nil
						cfg.Agents[target.agent] = agent
						cfg.Adapters = fakeAdapterResolver{launch: acp.AdapterLaunch{Command: os.Args[0], Args: []string{"-test.run=TestFakeACPAgentProcess"}}}
					}
				})
			}
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			first := newManager()
			job, err := first.Spawn(ctx, acp.SpawnRequest{ACPAgent: target.agent, Slug: "native-plugin", Directory: workspace})
			if err != nil {
				first.Close()
				t.Fatal(err)
			}
			sendAndWait(t, ctx, first, job.SessionID, "first")
			first.Close()
			second := newManager()
			t.Cleanup(second.Close)
			sendAndWait(t, ctx, second, job.SessionID, "restored")
			seen := map[string]int{}
			for _, request := range readFakeACPRequests(t, requests) {
				if request.Method == "session/prompt" {
					input := acpRequestContext(t, request)
					for _, name := range []string{"alpha:query", "beta:only", "plain", "pptx"} {
						if strings.Count(input, "<name>"+name+"</name>") != 1 {
							t.Fatalf("%s expected one copy of skill %s", request.Method, name)
						}
					}
					if strings.Contains(input, "<name>alpha:native</name>") == target.managed || !strings.Contains(input, filepath.Join(workspace, ".agents", "skills", "query", "SKILL.md")) {
						t.Fatalf("incorrect skill ownership in %s: %s", request.Method, input)
					}
					for _, name := range []string{"broken-json", "broken-name", "broken-file"} {
						if !strings.Contains(input, "<name>"+name+":query</name>") || !strings.Contains(input, filepath.Join(root, "plugins", name, "skills", "query", "SKILL.md")) {
							t.Fatalf("%s lost the skipped plugin's original skill: %s", request.Method, name)
						}
					}
					seen[request.Method]++
					continue
				}
				if request.Method != "session/new" && request.Method != "session/resume" {
					continue
				}
				var params struct {
					Meta struct {
						SystemPrompt any `json:"systemPrompt"`
						ClaudeCode   struct {
							Options struct {
								Plugins []map[string]any `json:"plugins"`
							} `json:"options"`
						} `json:"claudeCode"`
					} `json:"_meta"`
				}
				if err := json.Unmarshal(request.Params, &params); err != nil {
					t.Fatal(err)
				}
				prompt, _ := params.Meta.SystemPrompt.(string)
				if target.agent == acp.AgentClaude {
					prompt, _ = params.Meta.SystemPrompt.(map[string]any)["append"].(string)
				}
				if strings.Contains(prompt, "<available_skills>") {
					t.Fatalf("skill catalogue entered the prefix for %s", request.Method)
				}

				native := params.Meta.ClaudeCode.Options.Plugins
				if target.managed {
					if len(native) != 2 {
						t.Fatalf("native startup folders in %s = %+v", request.Method, native)
					}
					for i, name := range []string{"alpha", "beta"} {
						expected := map[string]any{"type": "local", "path": filepath.Join(root, "plugins", name), "skipMcpDiscovery": true}
						if !reflect.DeepEqual(native[i], expected) {
							t.Fatalf("native startup option in %s = %+v", request.Method, native[i])
						}
					}
				} else if len(native) != 0 {
					t.Fatalf("unsupported adapter received native startup folders: %+v", native)
				}
				seen[request.Method]++
			}
			if seen["session/new"] != 1 || seen["session/resume"] != 1 || seen["session/prompt"] != 2 {
				t.Fatalf("new/restore requests = %+v", seen)
			}
			catalog, err := skills.LoadForWorkspace(root, workspace)
			if err != nil || strings.Count(catalog.Prompt(), "<name>pptx</name>") != 1 || !strings.Contains(catalog.Prompt(), filepath.Join(root, "plugins", "alpha", "skills", "native", "SKILL.md")) || !strings.Contains(catalog.Prompt(), filepath.Join(workspace, ".agents", "skills", "query", "SKILL.md")) {
				t.Fatalf("composer catalogue changed: %+v %v", catalog, err)
			}
			listed, err := installed.List()
			if err != nil || len(listed) != 5 {
				t.Fatalf("plugin inventory = %+v %v", listed, err)
			}
			for _, plugin := range listed {
				if strings.HasPrefix(plugin.Name, "broken-") {
					if len(plugin.Warnings) != 1 || !strings.Contains(plugin.Warnings[0], "Native Claude loading skipped:") {
						t.Fatalf("missing native fallback warning on %s: %+v", plugin.Name, plugin.Warnings)
					}
				} else if len(plugin.Warnings) != 0 {
					t.Fatalf("valid plugin %s received another plugin's warning: %+v", plugin.Name, plugin.Warnings)
				}
			}
		})
	}
}

func TestDisabledPluginExcludedFromNativeAndCatalogueFallback(t *testing.T) {
	root := t.TempDir()
	files := map[string]string{
		"plugins/enabled-broken/plugin.json":             `{"name":"enabled-broken"}`,
		"plugins/enabled-broken/skills/query/SKILL.md":   "---\nname: query\ndescription: Enabled fallback skill\n---\n",
		"plugins/disabled-broken/plugin.json":            `{"name":"disabled-broken"}`,
		"plugins/disabled-broken/skills/query/SKILL.md":  "---\nname: query\ndescription: Disabled fallback skill\n---\n",
		"plugins/disabled-native/plugin.json":            `{"name":"disabled-native"}`,
		"plugins/disabled-native/skills/native/SKILL.md": "---\nname: native\ndescription: Disabled native skill\n---\n",
	}
	for path, body := range files {
		path = filepath.Join(root, filepath.FromSlash(path))
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"enabled-broken", "disabled-broken"} {
		if err := os.MkdirAll(filepath.Join(root, "plugins", name, ".claude-plugin", "plugin.json"), 0700); err != nil {
			t.Fatal(err)
		}
	}

	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	for _, id := range []string{"disabled-broken", "disabled-native"} {
		if err := store.SavePluginState(t.Context(), storage.PluginStateRecord{PluginID: id, Enabled: false}); err != nil {
			t.Fatal(err)
		}
	}

	installed := plugins.New(runtimefiles.New(root)).WithStateStore(store)
	workspace := filepath.Join(root, "work")
	if err := os.MkdirAll(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	requests := filepath.Join(root, "requests.jsonl")
	manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentClaude, map[string]string{"JAZ_FAKE_ACP_REQUEST_LOG": requests}, "", "", func(cfg *acp.Config) {
		cfg.ClaudePlugins = installed.ClaudePlugins
		cfg.Workspace = workspace
		builder := coordinator.NewBuilder(root, workspace, "", nil).WithPluginFilter(func(id string) bool {
			return installed.IsEnabled(context.Background(), id)
		})
		cfg.SystemPrompt = builder
		cfg.TurnContext = builder.TurnContext
		agent := cfg.Agents[acp.AgentClaude]
		agent.ManagedAdapter = acp.AgentClaude
		agent.Command = ""
		agent.Args = nil
		cfg.Agents[acp.AgentClaude] = agent
		cfg.Adapters = fakeAdapterResolver{launch: acp.AdapterLaunch{Command: os.Args[0], Args: []string{"-test.run=TestFakeACPAgentProcess"}}}
	})
	t.Cleanup(manager.Close)

	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	job, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: acp.AgentClaude, Slug: "disabled-plugin", Directory: workspace})
	if err != nil {
		t.Fatal(err)
	}
	sendAndWait(t, ctx, manager, job.SessionID, "hello")

	seenNew := 0
	for _, request := range readFakeACPRequests(t, requests) {
		if request.Method == "session/prompt" {
			input := acpRequestContext(t, request)
			if !strings.Contains(input, "<name>enabled-broken:query</name>") || !strings.Contains(input, filepath.Join(root, "plugins", "enabled-broken", "skills", "query", "SKILL.md")) {
				t.Fatalf("enabled fallback plugin missing original skill path in catalogue: %s", input)
			}
			if strings.Contains(input, "disabled-broken:query") || strings.Contains(input, "disabled-native:native") {
				t.Fatalf("explicitly disabled plugin leaked into catalogue: %s", input)
			}

			continue
		}
		if request.Method != "session/new" {
			continue
		}
		seenNew++
		var params struct {
			Meta struct {
				SystemPrompt map[string]any `json:"systemPrompt"`
				ClaudeCode   struct {
					Options struct {
						Plugins []map[string]any `json:"plugins"`
					} `json:"options"`
				} `json:"claudeCode"`
			} `json:"_meta"`
		}
		if err := json.Unmarshal(request.Params, &params); err != nil {
			t.Fatal(err)
		}
		prompt, _ := params.Meta.SystemPrompt["append"].(string)
		if strings.Contains(prompt, "<available_skills>") {
			t.Fatal("skill catalogue entered the static prefix")
		}
		if len(params.Meta.ClaudeCode.Options.Plugins) != 0 {
			t.Fatalf("disabled or broken plugins passed to native Claude options: %+v", params.Meta.ClaudeCode.Options.Plugins)
		}
	}
	if seenNew != 1 {
		t.Fatalf("session/new count = %d, want 1", seenNew)
	}
}
