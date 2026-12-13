//go:build !windows

package acp_test

import (
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/jaztools"
	mcpruntime "github.com/gluonfield/jaz/backend/internal/mcp"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/protocol"
)

type catalogRevision struct{ atomic.Uint64 }

func (r *catalogRevision) Revision() uint64 { return r.Load() }

func (*catalogRevision) LookupMCPTool(string) (protocol.MCPInvocation, bool) {
	return protocol.MCPInvocation{}, false
}

func TestChangedCatalogResumesAnIdleHTTPMCPAgent(t *testing.T) {
	type thread struct {
		revision       *catalogRevision
		send           func(string)
		launches       func() (starts, resumed int)
		deferDiscovery func() error
	}
	start := func(t *testing.T, agent string, httpMCP bool) thread {
		logs := t.TempDir()
		startLog, requestLog := filepath.Join(logs, "starts"), filepath.Join(logs, "requests")
		env := map[string]string{"JAZ_FAKE_ACP_RESUME": "1", "JAZ_FAKE_ACP_START_LOG": startLog, "JAZ_FAKE_ACP_REQUEST_LOG": requestLog}
		if httpMCP {
			env["JAZ_FAKE_ACP_MCP_HTTP"] = "1"
			if agent != acp.AgentAntigravity {
				env["JAZ_FAKE_ACP_EXPECT_MCP"] = "1"
			}
		}
		store := newProviderSubagentStore(t)
		manager := newFakeNamedAgentManagerWithOptions(t, store, t.TempDir(), agent, env, "", "", func(config *acp.Config) {
			fixture := config.Agents[agent]
			fixture.Args = append(fixture.Args, "--")
			config.Agents[agent] = fixture
			config.MCPServers = staticMCPServers{servers: []mcpconfig.Server{
				mcpruntime.ProxyServerConfig("http://127.0.0.1:5299/mcp/proxy"),
				jaztools.ServerConfig("http://127.0.0.1:5299/mcp/jaztools"),
			}}
		})
		manager.Events = sessionevents.New()
		manager.TurnFinished = (&server.Server{Store: store, ACP: manager, Locks: sessionlock.New(), Events: manager.Events}).HandleACPTurnFinished
		revision := &catalogRevision{}
		manager.SetMCPCatalog(revision)
		ctx, id := startIdleThread(t, manager, agent)
		return thread{
			revision: revision,
			send: func(message string) {
				t.Helper()
				if err := turn(ctx, manager, id, message); err != nil {
					t.Fatal(err)
				}
			},
			launches: func() (int, int) {
				return processStarts(t, startLog), requestsSent(t, requestLog, "session/resume")
			},
			deferDiscovery: func() error {
				return manager.SetDeferredMCPTools(ctx, id, true)
			},
		}
	}

	t.Run("codex", func(t *testing.T) {
		codex := start(t, acp.AgentCodex, true)
		codex.send("same catalog")
		if starts, _ := codex.launches(); starts != 1 {
			t.Fatalf("process starts = %d, want the process kept while the catalog is unchanged", starts)
		}
		codex.revision.Add(1)
		codex.send("task build=running")
		if starts, resumed := codex.launches(); starts != 2 || resumed != 1 {
			t.Fatalf("process starts = %d, session/resume = %d; want the thread resumed in a new process", starts, resumed)
		}
		codex.revision.Add(1)
		codex.send("task build=completed")
		if starts, _ := codex.launches(); starts != 2 {
			t.Fatalf("process starts = %d, want the process kept while its background task runs", starts)
		}
		codex.send("after the task")
		if starts, resumed := codex.launches(); starts != 3 || resumed != 2 {
			t.Fatalf("process starts = %d, session/resume = %d; want the relaunch once the task ended", starts, resumed)
		}
	})

	t.Run("codex keeps native discovery", func(t *testing.T) {
		codex := start(t, acp.AgentCodex, true)
		if err := codex.deferDiscovery(); err == nil {
			t.Fatal("gateway opt-in replaced native tool names")
		}
		if starts, _ := codex.launches(); starts != 1 {
			t.Fatalf("rejected gateway opt-in restarted the agent: %d starts", starts)
		}
		codex.revision.Add(1)
		codex.send("changed catalog")
		if starts, resumed := codex.launches(); starts != 2 || resumed != 1 {
			t.Fatalf("native catalogue change did not resume: %d starts, %d resumes", starts, resumed)
		}
	})

	for _, agent := range []string{acp.AgentClaude, acp.AgentAntigravity} {
		t.Run(agent, func(t *testing.T) {
			thread := start(t, agent, true)
			thread.revision.Add(1)
			thread.send("changed catalog")
			if starts, resumed := thread.launches(); starts != 2 || resumed != 1 {
				t.Fatalf("process starts = %d, session/resume = %d; want an automatic resume", starts, resumed)
			}
		})
	}

	t.Run("agent without HTTP MCP", func(t *testing.T) {
		other := start(t, "fake", false)
		other.revision.Add(1)
		other.send("changed catalog")
		if starts, _ := other.launches(); starts != 1 {
			t.Fatalf("process starts = %d; agent does not consume the catalog", starts)
		}
	})
}
