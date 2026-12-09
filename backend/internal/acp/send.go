package acp

import (
	"context"
	"errors"
	"fmt"
	"time"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/goal"
	"github.com/gluonfield/jaz/backend/internal/sessiongoal"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/turnrunner"
	sharedprompt "github.com/gluonfield/jaz/protocol/prompt"
)

var ErrSteeringUnsupported = fmt.Errorf("acp %w", turnrunner.ErrSteeringUnsupported)

var errTurnEnded = fmt.Errorf("%w: agent turn ended before steering", ErrSteeringUnsupported)

// errPromptPending refuses a steer while the turn's next prompt has not
// reached the agent, as while it waits to retry a provider failure.
var errPromptPending = fmt.Errorf("%w: the turn's next prompt has not reached the agent", ErrSteeringUnsupported)

var errQuestionPending = errors.New("the turn is waiting for an answer")
var errPlanChange = errors.New("cannot switch a running turn to plan mode")

type turnInProgressError struct {
	done      <-chan struct{}
	finishing bool
}

func (e *turnInProgressError) Error() string {
	return "session is already running"
}

type retryTurnSession string

func (retryTurnSession) Error() string {
	return "the agent lost its ACP session while preparing the turn"
}

// sendConflict refuses a turn while another runs or ends, and while a new
// thread's agent waits for the turn it was created with unless this send
// starts it.
func (j *jobState) sendConflict(claimed bool) *turnInProgressError {
	j.mu.RLock()
	defer j.mu.RUnlock()
	return j.sendConflictLocked(claimed)
}

func (j *jobState) sendConflictLocked(claimed bool) *turnInProgressError {
	if j.turn != nil {
		return &turnInProgressError{done: j.turn.done, finishing: j.turn.promptCalls == 0 || (j.State != StateRunning && j.State != StateStarting)}
	}
	if j.finishing != nil {
		return &turnInProgressError{done: j.finishing, finishing: true}
	}
	if j.State == StateStarting && !claimed {
		return &turnInProgressError{}
	}
	return nil
}

type sendTranscriptMode int

const (
	sendTranscriptUserMessage sendTranscriptMode = iota
	sendTranscriptHidden
)

type sendOptions struct {
	activeOperation       string
	transcript            sendTranscriptMode
	requireCompactSupport bool
	requireActiveGoal     bool
	allowSilence          bool
	output                *storage.TurnOutput
	owes                  []storage.Recipient
	retries               int
	continuationOf        time.Time
	frozenPrompt          *storage.TurnPrompt
	frozenSteers          []storage.TurnPrompt
	continuing            bool
	// claimed starts the turn a new thread was created with.
	claimed bool
}

type InternalTurnRequest struct {
	Session string
	Message string
	Output  *storage.TurnOutput
	// AllowSilence lets the turn end without a message or tool call, for
	// turns whose agent may rightly have nothing to say.
	AllowSilence bool
}

func (m *Manager) Send(ctx context.Context, req SendRequest) (Job, error) {
	return m.send(ctx, req, sendOptions{transcript: sendTranscriptUserMessage})
}

// ContinueGoal starts an automatic follow-up turn for a still-active goal.
func (m *Manager) ContinueGoal(ctx context.Context, session string) (Job, error) {
	return m.send(ctx, SendRequest{
		Session:       session,
		Message:       jazGoalContinuationMessage,
		Completion:    CompletionAsync,
		GoalRequested: true,
	}, sendOptions{transcript: sendTranscriptHidden, requireActiveGoal: true})
}

func (m *Manager) StartInternalTurn(ctx context.Context, req InternalTurnRequest) (Job, error) {
	return m.send(ctx, SendRequest{
		Session:    req.Session,
		Message:    req.Message,
		Completion: CompletionAsync,
	}, sendOptions{transcript: sendTranscriptHidden, allowSilence: req.AllowSilence, output: req.Output})
}

func (m *Manager) Compact(ctx context.Context, req CompactRequest) (Job, error) {
	return m.send(ctx, SendRequest{
		Session:    req.Session,
		Message:    CompactCommand,
		Completion: CompletionInline,
	}, sendOptions{
		activeOperation:       ActiveOperationCompact,
		transcript:            sendTranscriptHidden,
		requireCompactSupport: true,
	})
}

func (m *Manager) send(ctx context.Context, req SendRequest, opts sendOptions) (Job, error) {
	for retriedSession := false; ; {
		if err := ctx.Err(); err != nil {
			return Job{}, err
		}
		job, err := m.sendOnce(ctx, req, opts)
		if ref, replaced := errors.AsType[retryTurnSession](err); replaced || isMissingACPSession(err) {
			if retriedSession {
				return Job{}, retryTurnSession(req.Session)
			}
			if replaced {
				req.Session = string(ref)
			}
			retriedSession = true
			continue
		}
		var active *turnInProgressError
		if !errors.As(err, &active) || !active.finishing {
			return job, err
		}
		select {
		case <-active.done:
		case <-ctx.Done():
			return Job{}, ctx.Err()
		}
	}
}

func (m *Manager) sendOnce(ctx context.Context, req SendRequest, opts sendOptions) (Job, error) {
	if err := m.store.CheckTaskAdmission(req.Session); err != nil {
		return Job{}, err
	}
	hasFrozenInput := opts.frozenPrompt != nil && (opts.frozenPrompt.Input != nil || len(opts.frozenPrompt.ProviderBlocks) > 0)
	if !hasFrozenInput && !storage.HasMessageContent(req.Message, req.Contexts, req.Attachments) {
		return Job{}, fmt.Errorf("message is required")
	}
	job, err := m.job(req.Session)
	if err != nil {
		job, err = m.resume(ctx, req.Session)
	}
	if err != nil {
		return Job{}, err
	}
	local := m.localAgent(job.ACPAgent)
	if m.configuredLocal(job.ACPAgent) && local == nil {
		return Job{}, fmt.Errorf("local acp agent %q is not registered", job.ACPAgent)
	}
	job.sendMu.Lock()
	if err := job.sendConflict(opts.claimed); err != nil {
		job.sendMu.Unlock()
		return Job{}, fmt.Errorf("%s: %w", job.Slug, err)
	}
	job.sendMu.Unlock()
	if req.FromUser && req.questionAnswer == "" && opts.transcript == sendTranscriptUserMessage {
		if err := m.cancelQuestions(job.ID, "user_input"); err != nil {
			return Job{}, err
		}
	}
	if local == nil {
		job, err = m.acquireSessionProcess(ctx, job)
		if err != nil {
			return Job{}, err
		}
		defer job.release()
	}
	job.sendMu.Lock()
	defer job.sendMu.Unlock()
	if local == nil && m.sessionPeer(job) == nil {
		return Job{}, retryTurnSession(job.ID)
	}
	if opts.requireCompactSupport && !m.supportsSessionCommand(job, "compact") {
		return Job{}, fmt.Errorf("compact is not available for acp agent %q", job.ACPAgent)
	}
	if err := job.sendConflict(opts.claimed); err != nil {
		return Job{}, fmt.Errorf("%s: %w", job.Slug, err)
	}
	if opts.requireActiveGoal {
		session, err := m.store.LoadSession(job.ID)
		if err != nil {
			return Job{}, err
		}
		if !goal.Continuable(session.Goal) {
			return Job{}, sessiongoal.ErrNoActiveGoal
		}
	}
	err = m.refreshMCPBeforeTurn(ctx, job)
	if err == nil {
		err = m.prepareModeForTurn(ctx, job, req.PlanRequested)
	}
	if isMissingACPSession(err) {
		job.mu.Lock()
		job.retired = true
		job.mu.Unlock()
		return Job{}, retryTurnSession(job.ID)
	}
	if err != nil {
		return Job{}, err
	}
	release, err := m.admit()
	if err != nil {
		return Job{}, err
	}
	defer release()
	contexts := storage.NormalizeMessageContexts(req.Contexts)
	job.mu.Lock()
	job.promptWrapped = len(contexts) > 0
	job.mu.Unlock()
	session, err := m.store.LoadSession(job.ID)
	if err != nil {
		return Job{}, err
	}
	pending := opts.frozenPrompt
	if pending != nil {
		frozen := *pending
		pending = &frozen
	}
	promptDigest := session.PromptDigest
	if session.Turn != nil && (opts.continuing || pending != nil) {
		promptDigest = session.Turn.PromptDigest
	}
	if pending == nil {
		var sections sharedprompt.Sections
		if !opts.continuing && opts.activeOperation != ActiveOperationCompact {
			sections, promptDigest, err = m.newTurnContext(ctx, job, session, opts.output)
			if err != nil {
				return Job{}, err
			}
		}
		pending = freezeTurnPrompt(req, contexts, sections)
	}
	notifyParent := req.ParentVisible && req.Completion.propagates() && !req.PlanRequested
	// Work a parent starts while answering a bot reports back to that bot.
	parentOutput := req.ParentOutput
	if notifyParent && req.From != "" && req.From == job.ParentID {
		if parentOutput, err = m.answering(req.From); err != nil {
			return Job{}, err
		}
	}
	var prompt acpschema.PromptRequest
	var steers []acpschema.PromptRequest
	if local != nil {
		if pending.Input == nil || len(opts.frozenSteers) > 0 {
			return Job{}, fmt.Errorf("cannot replay native prompt data in a local agent")
		}
	} else {
		prompt, err = m.journalPrompt(job, pending)
		if err != nil {
			return Job{}, err
		}
		for i := range opts.frozenSteers {
			request, err := m.journalPrompt(job, &opts.frozenSteers[i])
			if err != nil {
				return Job{}, err
			}
			steers = append(steers, request)
		}
	}
	output := opts.output
	if opts.transcript == sendTranscriptUserMessage && req.FromUser {
		output = &storage.TurnOutput{User: true}
	}
	turn := storage.Turn{
		StartedAt:      time.Now().UTC(),
		ContinuationOf: opts.continuationOf,
		PlanRequested:  req.PlanRequested, GoalRequested: req.GoalRequested, ActiveOperation: opts.activeOperation,
		ParentVisible: req.ParentVisible, NotifyParent: notifyParent,
		AllowSilence: opts.allowSilence, Output: output, ParentOutput: parentOutput,
		PromptDigest: promptDigest, Retries: opts.retries, Prompt: pending, Owes: opts.owes, Steers: opts.frozenSteers,
	}
	var messages []storage.Message
	if opts.transcript == sendTranscriptUserMessage {
		messages = append(messages, userMessageRecord(req, contexts))
	}
	done, err := m.claimTurn(job, turn, req.Completion, opts.claimed, messages)
	if err != nil {
		return Job{}, fmt.Errorf("%s: %w", job.Slug, err)
	}
	m.log.Info("acp turn started", "session", job.ID, "agent", job.ACPAgent, "plan", req.PlanRequested, "goal", req.GoalRequested, "operation", opts.activeOperation)
	m.touchAttention(parentSessionIDs(job.eventView())...)
	m.publishSessionChanged(job.ID)
	if err := m.publishACP(job.eventView()); err != nil {
		go m.failPromptCall(done, job, fmt.Errorf("persist initial session events: %w", err))
	} else if local != nil {
		go m.runLocalPrompt(context.WithoutCancel(ctx), job, local, pending.Input.Text, req.Attachments)
	} else {
		if job.steerMethod == steerPromptQueueing {
			m.startJournaledSteers(job, done, steers)
			steers = nil
		}
		go m.runPrompt(context.Background(), job, prompt, steers...)
	}
	return job.Snapshot(), nil
}

// claimTurn starts a send's turn, with the user's messages, unless another
// turn holds the thread. It stores the turn under the job's lock, so the agent
// cannot begin a run of its own in between (see startAgentRun).
func (m *Manager) claimTurn(job *jobState, turn storage.Turn, completion CompletionMode, claimed bool, messages []storage.Message) (chan struct{}, error) {
	job.mu.Lock()
	defer job.mu.Unlock()
	if job.retired {
		return nil, retryTurnSession(job.ID)
	}
	if conflict := job.sendConflictLocked(claimed); conflict != nil {
		return nil, conflict
	}
	if err := m.store.StartSessionTurn(job.ID, turn, messages...); err != nil {
		return nil, fmt.Errorf("start session turn: %w", err)
	}
	return job.beginTurnLocked(completion, turn).done, nil
}

// SteerInternal hands a hidden message to the thread's running turn, as
// StartInternalTurn starts a hidden turn. A user's steer supersedes the
// questions the turn is waiting on; a hidden message must not, so it is
// refused while one is pending. A message carrying the user's words, as
// their group post does, makes the turn answer them.
func (m *Manager) SteerInternal(ctx context.Context, session, message string, fromUser bool) (Job, error) {
	return m.Steer(ctx, SteerRequest{Session: session, Message: message, transcript: sendTranscriptHidden, FromUser: fromUser})
}

func (m *Manager) Steer(ctx context.Context, req SteerRequest) (Job, error) {
	job, err := m.job(req.Session)
	if err != nil {
		return Job{}, fmt.Errorf("%w: %v", ErrSteeringUnsupported, err)
	}
	if !storage.HasMessageContent(req.Message, req.Contexts, req.Attachments) {
		return Job{}, fmt.Errorf("message is required")
	}
	if req.transcript == sendTranscriptUserMessage && req.QueuedSteer == nil && len(inputReceipts(req)) > 0 {
		session, err := m.store.LoadSession(job.ID)
		if err != nil {
			return Job{}, err
		}
		replayed, err := m.hasInputReceipt(session, req)
		if err != nil || replayed {
			return job.Snapshot(), err
		}
	}
	job.mu.RLock()
	method := job.steerMethod
	running := job.turn != nil && (job.State == StateRunning || job.State == StateStarting)
	planRequested := job.turn != nil && job.turn.planRequested
	retrying := running && job.turn.retrying
	asking := len(job.Permissions) > 0
	job.mu.RUnlock()
	if !running {
		return Job{}, errTurnEnded
	}
	if req.PlanRequested && !planRequested {
		return Job{}, errPlanChange
	}
	if method == steerUnsupported {
		return Job{}, ErrSteeringUnsupported
	}
	if retrying {
		return Job{}, errPromptPending
	}
	if asking && req.transcript == sendTranscriptHidden {
		return Job{}, errQuestionPending
	}
	local := m.localAgent(job.ACPAgent)
	if m.configuredLocal(job.ACPAgent) && local == nil {
		return Job{}, fmt.Errorf("local acp agent %q is not registered", job.ACPAgent)
	}
	if local != nil {
		return Job{}, ErrSteeringUnsupported
	}
	if err := job.waitFirstPromptSent(ctx); err != nil {
		return Job{}, err
	}
	peer := m.peer(job.ID)
	if peer == nil {
		return Job{}, fmt.Errorf("acp peer is not active")
	}
	contexts := storage.NormalizeMessageContexts(req.Contexts)
	var sections sharedprompt.Sections
	if req.FromUser && m.cfg.SteerNote != nil {
		session, err := m.store.LoadSession(job.ID)
		if err != nil {
			return Job{}, err
		}
		sections.Add(sharedprompt.Tasks, m.cfg.SteerNote(session))
	}
	pending := freezeTurnPrompt(req, contexts, sections)
	promptReq, err := m.journalPrompt(job, pending)
	if err != nil {
		return Job{}, err
	}
	slot, err := m.reserveSteer(job, req, contexts, pending)
	if errors.Is(err, errSteerReplayed) {
		return job.Snapshot(), nil
	}
	if err != nil {
		return Job{}, err
	}
	var handoff <-chan struct{}
	if req.transcript == sendTranscriptUserMessage {
		handoff = m.cancelPendingPermissionsForSteer(job, slot.done, req.questionAnswer)
		if req.FromUser && req.questionAnswer == "" {
			if err := m.cancelQuestions(job.ID, "user_input"); err != nil {
				go m.failPromptCall(slot.done, job, err)
				return Job{}, err
			}
		}
		m.touchJobAttention(job)
	} else {
		handoff = job.currentPromptHandoff(slot.done)
	}
	m.publishACP(job.eventView())
	go m.runSteerCallAfterHandoff(context.Background(), job, slot, handoff, method, promptReq)
	return job.Snapshot(), nil
}

// steerSlot is a steer's place in its turn. Steers go out in the order they
// were made: each waits until the one before it is on the wire.
type steerSlot struct {
	done  chan struct{}
	after <-chan struct{}
	sent  chan struct{}
}

var errSteerReplayed = errors.New("steer receipt already admitted")

func (m *Manager) reserveSteer(job *jobState, req SteerRequest, contexts []storage.MessageContext, pending *storage.TurnPrompt) (steerSlot, error) {
	job.mu.Lock()
	defer job.mu.Unlock()
	session, err := m.store.LoadSession(job.ID)
	if err != nil {
		return steerSlot{}, err
	}
	if req.transcript == sendTranscriptUserMessage && req.QueuedSteer == nil {
		if replayed, err := m.hasInputReceipt(session, req); err != nil {
			return steerSlot{}, err
		} else if replayed {
			return steerSlot{}, errSteerReplayed
		}
	}
	if job.turn == nil || job.turn.promptCalls == 0 || (job.State != StateRunning && job.State != StateStarting) {
		return steerSlot{}, errTurnEnded
	}
	// The gate is closed once the turn's latest prompt reached the agent; a
	// retry reopens it until its continuation does.
	if job.turn.retrying || !job.turn.firstPromptSentClosed {
		return steerSlot{}, errPromptPending
	}
	if job.steerMethod == steerUnsupported {
		return steerSlot{}, ErrSteeringUnsupported
	}
	if session.Turn == nil {
		return steerSlot{}, fmt.Errorf("active turn is missing from storage")
	}
	update := storage.TurnUpdate{
		QueuedSteer:   req.QueuedSteer,
		GoalRequested: session.Turn.GoalRequested || req.GoalRequested,
		ParentVisible: session.Turn.ParentVisible || req.ParentVisible,
		User:          req.FromUser,
	}
	update.NotifyParent = update.ParentVisible && job.turn.completion.propagates() && !session.Turn.PlanRequested
	queued := job.steerMethod == steerPromptQueueing
	// A queued prompt waits for the agent to take it in, and a restart before
	// then would lose it, so the turn keeps it until then. The agent's own
	// run reports no take-in, so a steer into it is not kept.
	if queued && !job.turn.agentRun {
		update.Steer = pending
	} else {
		update.NativeSteer = pending
	}
	var messages []storage.Message
	if req.transcript == sendTranscriptUserMessage {
		messages = append(messages, userMessageRecord(req, contexts))
	}
	if err := m.store.UpdateTurn(job.ID, update, messages...); err != nil {
		return steerSlot{}, fmt.Errorf("reserve steering: %w", err)
	}
	job.turn.goalRequested = update.GoalRequested
	if req.ParentVisible {
		job.ParentVisible = true
	}
	job.turn.promptCalls++
	if queued {
		job.turn.unsent++
	}
	if update.Steer != nil {
		job.turn.kept++
	}
	slot := steerSlot{done: job.turn.done, after: job.turn.steerSent, sent: make(chan struct{})}
	job.turn.steerSent = slot.sent
	return slot, nil
}

func (m *Manager) runSteerCallAfterHandoff(ctx context.Context, job *jobState, slot steerSlot, handoff <-chan struct{}, method steerMethod, prompt acpschema.PromptRequest) {
	done := slot.done
	for _, wait := range []<-chan struct{}{handoff, slot.after} {
		if wait == nil {
			continue
		}
		select {
		case <-wait:
		case <-done:
			return
		}
	}
	select {
	case <-done:
		return
	default:
	}
	ctx, sent := whenSent(ctx, slot.sent)
	defer sent()
	switch method {
	case steerPromptQueueing:
		m.runPromptCall(ctx, job, done, prompt)
	case steerNative:
		m.runNativeSteerCall(ctx, job, done, prompt)
	case steerGrokInterject:
		m.runGrokInterject(ctx, job, done, prompt)
	}
}

// answering is what sender's running turn answers, when it answers another
// bot; the result of work it starts goes on to answer it.
func (m *Manager) answering(sender string) (*storage.TurnOutput, error) {
	if sender == "" {
		return nil, nil
	}
	session, err := m.store.LoadSession(sender)
	if err != nil || session.Turn == nil {
		return nil, err
	}
	return session.Turn.Output.Continuation(), nil
}

func userMessageRecord(req SendRequest, contexts []storage.MessageContext) storage.Message {
	message := storage.UserMessageRecord(req.Message, contexts, req.Attachments)
	if req.questionAnswer != "" {
		message.Blocks = append(message.Blocks, storage.Block{Type: storage.BlockTypeQuestionAnswer, RequestID: req.questionAnswer})
	}
	if req.ClientRequestID != "" {
		message.Blocks = append(message.Blocks, storage.Block{Type: storage.BlockTypeClientRequest, RequestID: req.ClientRequestID})
	}
	message.FromUser = req.FromUser
	return message
}
