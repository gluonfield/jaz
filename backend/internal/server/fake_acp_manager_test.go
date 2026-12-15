package server

import (
	"context"
	"github.com/gluonfield/jaz/backend/internal/turnrunner"
	"slices"
	"sync"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type fakeACPManager struct {
	mu             sync.Mutex
	sent           acp.SendRequest
	internal       acp.InternalTurnRequest
	internalCalls  int
	continueGoals  []string
	compacted      acp.CompactRequest
	steered        acp.SteerRequest
	sideChat       acp.SideChatRequest
	answered       acp.InteractiveAnswer
	sendCtxErr     error
	compactCtxErr  error
	steerCtxErr    error
	sendPlatform   string
	sideCtxErr     error
	answerCtxErr   error
	cancelCtxErr   error
	sendDeadline   time.Time
	cancelled      bool
	sendErr        error
	internalErr    error
	compactErr     error
	steerErr       error
	onSteer        func()
	steerSupported bool
	sideErr        error
	answerErr      error
	statusCalls    int
	job            acp.Job
	jobs           []acp.Job
	spawnStore     storage.SessionStore
	spawned        acp.SpawnRequest
	created        acp.SpawnRequest
	spawnErr       error
	utilityPrompt  acp.UtilityPromptRequest
	utilityText    string
	utilityErr     error
	cancelRelease  chan struct{}
}

func (f *fakeACPManager) ResumeInterruptedTurn(ctx context.Context, id string) error {
	_, err := f.StartInternalTurn(ctx, acp.InternalTurnRequest{Session: id, Message: "Continue from where you left off."})
	return err
}

func (f *fakeACPManager) RetireFinishedAgent(string) {}

func (f *fakeACPManager) CreateThread(ctx context.Context, req acp.SpawnRequest, creation storage.ThreadCreation, _ func(string, *storage.QueuedMessage) error) (storage.ThreadCreationResult, error) {
	if creation.Opening != nil {
		panic("opening turn tests require the real manager")
	}
	session, err := f.CreateSession(ctx, req)
	return storage.ThreadCreationResult{Session: session}, err
}

func (f *fakeACPManager) CreateSession(_ context.Context, req acp.SpawnRequest) (storage.Session, error) {
	f.mu.Lock()
	f.created = req
	spawnStore := f.spawnStore
	spawnErr := f.spawnErr
	f.mu.Unlock()
	if spawnErr != nil {
		return storage.Session{}, spawnErr
	}
	if spawnStore == nil {
		return storage.Session{}, nil
	}
	return spawnStore.CreateSession(storage.CreateSession{
		Slug:            req.Slug,
		Title:           req.Title,
		Runtime:         storage.RuntimeACP,
		ModelProvider:   req.ACPAgent,
		Model:           req.Model,
		ReasoningEffort: req.ReasoningEffort,
		SourceType:      req.SourceType,
		SourceID:        req.SourceID,
		RuntimeRef: &storage.RuntimeRef{
			Type:            storage.RuntimeACP,
			Agent:           req.ACPAgent,
			Cwd:             req.Directory,
			ArtifactSurface: req.ArtifactSurface,
			MCPServerPolicy: req.MCPServerPolicy,
		},
	})
}

func (f *fakeACPManager) Spawn(_ context.Context, req acp.SpawnRequest) (acp.SpawnResult, error) {
	f.mu.Lock()
	f.spawned = req
	spawnStore := f.spawnStore
	spawnErr := f.spawnErr
	f.mu.Unlock()
	if spawnErr != nil {
		return acp.SpawnResult{}, spawnErr
	}
	if spawnStore == nil {
		return acp.SpawnResult{}, nil
	}
	session, err := spawnStore.CreateSession(storage.CreateSession{
		Slug:       req.Slug,
		Title:      req.Title,
		Runtime:    storage.RuntimeACP,
		SourceType: req.SourceType,
		SourceID:   req.SourceID,
		RuntimeRef: &storage.RuntimeRef{
			Type:            storage.RuntimeACP,
			Agent:           req.ACPAgent,
			SessionID:       "fake-acp-session",
			ArtifactSurface: req.ArtifactSurface,
			MCPServerPolicy: req.MCPServerPolicy,
		},
	})
	if err != nil {
		return acp.SpawnResult{}, err
	}
	return acp.SpawnResult{
		Status:    "created",
		SessionID: session.ID,
		Slug:      session.Slug,
		ACPAgent:  req.ACPAgent,
		State:     acp.StateIdle,
		Session:   session,
	}, nil
}

func (f *fakeACPManager) CheckSpawn(acp.SpawnRequest) error { return nil }

func (f *fakeACPManager) Agents() []string { return nil }

func (f *fakeACPManager) RunUtilityPrompt(_ context.Context, req acp.UtilityPromptRequest) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.utilityPrompt = req
	return f.utilityText, f.utilityErr
}

func (f *fakeACPManager) Send(ctx context.Context, req acp.SendRequest) (acp.Job, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = req
	f.sendCtxErr = ctx.Err()
	f.sendDeadline, _ = ctx.Deadline()
	f.sendPlatform = sessioncontext.ClientPlatform(ctx)
	return f.job, f.sendErr
}

func (f *fakeACPManager) SendNow(ctx context.Context, req acp.SendRequest) (acp.Job, error) {
	req.Completion = acp.CompletionAsync
	f.mu.Lock()
	state := f.job.State
	f.mu.Unlock()
	if state == acp.StateRunning || state == acp.StateStarting {
		return f.Steer(ctx, req)
	}
	return f.Send(ctx, req)
}

func (f *fakeACPManager) Input(ctx context.Context, req acp.SteerRequest) (acp.Job, error) {
	return f.SendNow(ctx, req)
}

func (f *fakeACPManager) Interrupt(ctx context.Context, req acp.SendRequest) (acp.Job, error) {
	req.Completion = acp.CompletionAsync
	f.mu.Lock()
	state := f.job.State
	f.mu.Unlock()
	if state == acp.StateRunning || state == acp.StateStarting {
		if _, err := f.Cancel(ctx, req.Session); err != nil {
			return acp.Job{}, err
		}
	}
	return f.Send(ctx, req)
}

func (f *fakeACPManager) StartInternalTurn(_ context.Context, req acp.InternalTurnRequest) (acp.Job, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.internal = req
	f.internalCalls++
	return f.job, f.internalErr
}

func (f *fakeACPManager) ContinueGoal(_ context.Context, session string) (acp.Job, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.continueGoals = append(f.continueGoals, session)
	return f.job, f.sendErr
}

func (f *fakeACPManager) Compact(ctx context.Context, req acp.CompactRequest) (acp.Job, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.compacted = req
	f.compactCtxErr = ctx.Err()
	return f.job, f.compactErr
}

func (f *fakeACPManager) CanSteer(string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.steerSupported && (f.job.State == acp.StateRunning || f.job.State == acp.StateStarting)
}

func (f *fakeACPManager) Steer(ctx context.Context, req acp.SteerRequest) (acp.Job, error) {
	f.mu.Lock()
	hook := f.onSteer
	f.mu.Unlock()
	if hook != nil {
		hook()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.steerSupported {
		return f.job, acp.ErrSteeringUnsupported
	}
	if f.steerErr == nil && req.Receipt != nil {
		req.Receipt.Steered = true
		req.Receipt.TurnID = req.ExpectedTurnID
	}
	f.steered = req
	f.steerCtxErr = ctx.Err()
	return f.job, f.steerErr
}

func (f *fakeACPManager) SendSideChat(ctx context.Context, req acp.SideChatRequest) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sideChat = req
	f.sideCtxErr = ctx.Err()
	return f.sideErr
}

func (f *fakeACPManager) Status(string) (acp.Job, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.statusCalls++
	return f.job, nil
}

func (f *fakeACPManager) allJobs() []acp.Job {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.jobs != nil {
		return append([]acp.Job(nil), f.jobs...)
	}
	if f.job.ID == "" && f.job.Slug == "" {
		return nil
	}
	return []acp.Job{f.job}
}

func (f *fakeACPManager) WithStoppedSessions(ids []string, remove func() error) error {
	for _, id := range ids {
		if slices.ContainsFunc(f.allJobs(), func(job acp.Job) bool { return job.ID == id }) {
			return nil
		}
	}
	return remove()
}

func (f *fakeACPManager) HydrationJobs(ids []string) map[string]acp.HydrationView {
	wanted := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		wanted[id] = struct{}{}
	}
	jobs := make(map[string]acp.HydrationView, len(ids))
	for _, job := range f.allJobs() {
		if _, ok := wanted[job.ID]; !ok {
			continue
		}
		jobs[job.ID] = acp.HydrationViewFromJob(job)
	}
	return jobs
}

func (f *fakeACPManager) AnswerInteractive(ctx context.Context, answer acp.InteractiveAnswer) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.answered = answer
	f.answerCtxErr = ctx.Err()
	return f.answerErr
}

func (f *fakeACPManager) Stop(ctx context.Context, id string) (acp.Job, error) {
	return f.Cancel(ctx, id)
}

func (f *fakeACPManager) CancelTurn(ctx context.Context, req turnrunner.CancelRequest) (turnrunner.TurnResult, error) {
	_, err := f.Cancel(ctx, req.ThreadID)
	return turnrunner.TurnResult{TurnID: req.TurnID, Disposition: turnrunner.DispositionCancelled}, err
}

func (f *fakeACPManager) Cancel(ctx context.Context, _ string) (acp.Job, error) {
	f.mu.Lock()
	f.cancelled = true
	f.cancelCtxErr = ctx.Err()
	job := f.job
	release := f.cancelRelease
	f.mu.Unlock()
	if release != nil {
		select {
		case <-release:
		case <-ctx.Done():
		}
	}
	return job, nil
}
