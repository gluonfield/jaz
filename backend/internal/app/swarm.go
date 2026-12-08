package app

import (
	"context"
	"slices"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	swarmapi "github.com/gluonfield/jaz/backend/internal/httpapi/swarm"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/swarm"
	"github.com/gluonfield/jaz/backend/internal/terminal"
	"github.com/gluonfield/jaz/backend/internal/worktrees"
	wire "github.com/gluonfield/jaz/protocol/swarm"
	"go.uber.org/fx"
)

type SwarmRuntime struct {
	manager *acp.Manager
	store   *sqlite.Store
	locks   *sessionlock.Locks
	pruner  worktrees.Pruner
}

func NewSwarmRuntime(manager *acp.Manager, store *sqlite.Store, workspace Workspace, locks *sessionlock.Locks, terminal *terminal.Manager, logger *log.Logger) swarm.Runtime {
	return SwarmRuntime{manager: manager, store: store, locks: locks, pruner: worktrees.Pruner{
		Store: store, Workspace: string(workspace), Runtime: manager, Lock: locks.Lock,
		Terminal: terminal.Active, Log: logger.WithPrefix("swarm worktrees"),
	}}
}

func (r SwarmRuntime) CreateWorker(ctx context.Context, parent storage.Session, worker swarm.Worker) (storage.Session, error) {
	agent := acp.CanonicalAgentName(worker.Agent)
	if agent == "" {
		agent = parent.RuntimeRef.Agent
	}
	model, provider, effort := worker.Model, worker.ModelProvider, worker.Thinking
	inheritModel := agent == parent.RuntimeRef.Agent && model == "" && provider == ""
	if inheritModel {
		model = parent.Model
		if parent.ModelProvider != agent {
			provider = parent.ModelProvider
		}
		if effort == "" {
			effort = parent.ReasoningEffort
		}
	}
	worktree := worker.Workspace == "branch"
	folders := make([]acp.Folder, 0, len(parent.RuntimeRef.AdditionalDirectories))
	for _, folder := range parent.RuntimeRef.AdditionalDirectories {
		folders = append(folders, acp.Folder{Path: folder.Cwd, Worktree: worktree})
	}
	return r.manager.CreateSession(ctx, acp.SpawnRequest{
		Title: worker.Name, ParentID: parent.ID, ACPAgent: agent, Model: model, ModelProvider: provider,
		ReasoningEffort: effort, StoredModel: inheritModel, Directory: parent.RuntimeRef.Cwd,
		Folders: folders, Worktree: worktree, WorkspaceID: parent.WorkspaceID, SpaceID: parent.SpaceID,
		SourceType: storage.SourceSwarmWorker,
	})
}

func (r SwarmRuntime) Activity(id string) swarm.Activity {
	session, err := r.store.LoadSession(id)
	if err != nil || session.Archived {
		return swarm.Activity{State: wire.Stopped}
	}
	activity := swarm.Activity{State: wire.Stopped, Wakeable: true}
	if len(session.QueuedMessages) > 0 || session.Turn != nil || session.Status == storage.StatusRunning || session.Status == storage.StatusInterrupted {
		activity.State = wire.Working
		queue := session.QueuedMessages
		activity.Queued = len(queue) > 0 && queue[0].Kind == storage.QueuedMessageKindSwarmWake &&
			!slices.ContainsFunc(queue, func(message storage.QueuedMessage) bool { return !message.IsInternal() })
		return activity
	}
	switch r.manager.LiveThreadState(id) {
	case acp.StateStarting, acp.StateRunning:
		activity.State = wire.Working
	case acp.StateIdle, acp.StateCancelled, acp.StateFailed:
		activity.State = wire.Waiting
	}
	return activity
}

func (r SwarmRuntime) Kill(ctx context.Context, id string, managed bool) error {
	if err := r.manager.UnloadThread(ctx, id); err != nil {
		return err
	}
	if !managed {
		return nil
	}
	return r.pruner.PruneThread(ctx, id)
}

func (r SwarmRuntime) DiscardWorker(ctx context.Context, id string, managed bool) error {
	if err := r.store.SetArchived(id, true); err != nil {
		return err
	}
	if err := r.store.UpdateSessionStatus(id, storage.StatusError, "Swarm worker setup did not complete.", time.Time{}); err != nil {
		return err
	}
	if managed {
		if err := r.pruner.PruneThread(ctx, id); err != nil {
			return err
		}
	}
	return r.store.DeleteThread(id)
}

func (r SwarmRuntime) SetModel(ctx context.Context, id string, choice swarm.ModelChoice) error {
	return r.manager.SetIdleThreadModel(ctx, id, swarmModelRequest(choice))
}

func (r SwarmRuntime) SetNextModel(ctx context.Context, id string, choice swarm.ModelChoice) error {
	defer r.locks.Lock(id)()
	session, err := r.store.LoadSession(id)
	if err != nil {
		return err
	}
	selection, err := r.manager.ResolveNextThreadModel(ctx, session, swarmModelRequest(choice))
	if err != nil {
		return err
	}
	return r.store.StageSwarmModel(ctx, id, selection)
}

func swarmModelRequest(choice swarm.ModelChoice) acp.SpawnRequest {
	return acp.SpawnRequest{
		ACPAgent: choice.Agent, Model: choice.Model, ModelProvider: choice.ModelProvider, ReasoningEffort: choice.Thinking,
	}
}

func SwarmRoutes(h *swarmapi.Handler) server.ThreadRoutes {
	return server.ThreadRoutes{
		{Pattern: "GET /v1/threads/{id}/swarm", Handle: h.Get},
		{Pattern: "GET /v1/threads/{id}/swarm/screenshots/{seq}/{index}", Handle: h.Screenshot},
	}
}

func StartSwarm(lc fx.Lifecycle, service *swarm.Service, drain func(string)) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	lc.Append(fx.Hook{
		OnStart: func(context.Context) error {
			go func() {
				defer close(done)
				service.Run(ctx, drain)
			}()
			return nil
		},
		OnStop: func(ctx context.Context) error {
			cancel()
			select {
			case <-done:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		},
	})
}
