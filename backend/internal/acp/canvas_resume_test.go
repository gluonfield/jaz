package acp_test

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	"github.com/gluonfield/jaz/backend/internal/visualize"
)

// A canvas thread's instructions name its board, so every way an agent session
// starts, including restoring one after a restart, must know the thread.
func TestCanvasThreadKeepsItsBoardAcrossManagerRestart(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	requestLog := filepath.Join(t.TempDir(), "requests.jsonl")
	root := t.TempDir()
	newManager := func() *acp.Manager {
		builder := coordinator.NewBuilder(root, "", "", nil)
		return acp.NewManager(store, acp.Config{
			Root:         root,
			Workspace:    t.TempDir(),
			SystemPrompt: builder,
			TurnContext:  builder.TurnContext,
			Agents: map[string]acp.AgentConfig{
				acp.AgentKimi: {
					Command: os.Args[0],
					Args:    []string{"-test.run=TestFakeACPAgentProcess"},
					Env: map[string]string{
						"JAZ_FAKE_ACP_AGENT":        "1",
						"JAZ_FAKE_ACP_LOAD":         "1",
						"JAZ_FAKE_ACP_TURN_CONTEXT": "1",
						"JAZ_FAKE_ACP_REQUEST_LOG":  requestLog,
					},
				},
			},
		}, log.New(io.Discard))
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	manager := newManager()
	spawned, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: acp.AgentKimi, Slug: "canvas", ArtifactSurface: string(visualize.SurfaceCanvas)})
	if err != nil {
		t.Fatal(err)
	}
	sendAndWait(t, ctx, manager, spawned.SessionID, "first")
	manager.Close()

	manager = newManager()
	t.Cleanup(manager.Close)
	sendAndWait(t, ctx, manager, spawned.SessionID, "after manager restart")

	board := filepath.Join(root, "canvases", spawned.SessionID, "canvas.json")
	var prefix string
	var prompts int
	for _, request := range readFakeACPRequests(t, requestLog) {
		switch request.Method {
		case "session/new", "session/load":
			var params struct {
				Meta map[string]string `json:"_meta"`
			}
			if err := json.Unmarshal(request.Params, &params); err != nil {
				t.Fatal(err)
			}
			current := params.Meta["systemPrompt"]
			if !strings.Contains(current, "## Canvas") || strings.Contains(current, board) {
				t.Fatalf("incorrect static canvas policy in %s", request.Method)
			}
			if prefix != "" && prefix != current {
				t.Fatal("restored canvas prefix changed")
			}
			prefix = current
		case "session/prompt":
			prompts++
			if !strings.Contains(acpRequestContext(t, request), board) {
				t.Fatalf("canvas turn did not receive board %s", board)
			}
		}
	}
	if prompts != 2 {
		t.Fatalf("sent %d canvas prompts, want 2", prompts)
	}
}
