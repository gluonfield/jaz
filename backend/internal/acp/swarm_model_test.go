package acp_test

import (
	"io"
	"path/filepath"
	"testing"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/app"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/swarm"
	"github.com/gluonfield/jaz/backend/internal/terminal"
	"github.com/gluonfield/jaz/backend/internal/threads"
)

func TestSwarmSelfSwitchKeepsTheCurrentNativeTurnAndChangesItsSuccessor(t *testing.T) {
	store, root := newTestStore(t)
	ctx := testContext(t)
	jaz := startJaz(t, ctx, store, root, map[string]string{
		"JAZ_FAKE_ACP_SET_CONFIG": "1",
		"JAZ_FAKE_ACP_SESSION_OPTIONS": `[{"id":"model","name":"Model","category":"model","type":"select",` +
			`"currentValue":"fake-small","options":[{"value":"fake-small","name":"Small"},{"value":"fake-large","name":"Large"}]}]`,
	})
	logger := log.New(io.Discard)
	runtime := app.NewSwarmRuntime(jaz.manager, store, app.Workspace(root), jaz.locks, terminal.New(), logger)
	board := swarm.New(store, store, threads.NewService(nil, store), runtime, jaz.events, logger)
	session, err := jaz.manager.CreateSession(ctx, acp.SpawnRequest{ACPAgent: acp.AgentCodex, Model: "fake-small"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(ctx, acp.SendRequest{Session: session.ID, Message: "/swarm work until released", FromUser: true, Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, ctx, jaz.manager, session.ID)
	if _, err := board.Title(ctx, session.ID, "Model test"); err != nil {
		t.Fatal(err)
	}
	if err := board.Model(ctx, session.ID, "", swarm.ModelChoice{Model: "fake-large"}); err != nil {
		t.Fatal(err)
	}
	if err := jaz.server.QueueInternalTurn(ctx, storage.TurnDelivery{SessionID: session.ID, Message: storage.NewInternalQueuedMessage("continue")}); err != nil {
		t.Fatal(err)
	}
	jaz.release()
	turnLog := filepath.Join(root, "turns.log")
	jaz.eventually("the successor turn using the selected model", func() bool {
		stored, err := store.LoadSession(session.ID)
		return err == nil && stored.Model == "fake-large" && stored.Status == storage.StatusIdle && stored.Turn == nil && len(stored.QueuedMessages) == 0
	})
	turns := readFakeTurns(t, turnLog)
	if len(turns) != 2 || turns[0].Model != "fake-small" || turns[1].Model != "fake-large" {
		t.Fatalf("native turn model selections = %+v", turns)
	}
}
