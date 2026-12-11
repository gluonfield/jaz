package cloudlocal

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

const (
	localTurnFlushInterval = 150 * time.Millisecond
	localTurnHeartbeatTick = 15 * time.Second
	localTurnBatchSize     = 50
	localTurnBatchBytes    = 24 << 20
)

type LeaseAPI interface {
	AppendLocalTurnEvents(context.Context, cloudsync.LocalTurnRef, []cloudsync.LocalTurnEvent) (time.Time, error)
	CompleteLocalTurn(context.Context, cloudsync.LocalTurnRef, cloudsync.CompleteLocalTurnRequest) error
}

const InputEventType = "cloud_local_input"

func InputEvent(req cloudsync.StartLocalTurnRequest) *protocol.Event {
	payload, _ := json.Marshal(req)
	return &protocol.Event{Type: InputEventType, Content: string(payload)}
}

type Relay struct {
	Ref       cloudsync.LocalTurnRef
	ExpiresAt time.Time
	RunnerID  string
	Cursor    int64
	Finished  <-chan *sessionevents.ACPEvent
	Cancel    func()
	Events    storage.SessionEventReader
	Bus       *sessionevents.Bus
	Cloud     LeaseAPI
	Log       *log.Logger
}

func (r Relay) Run() {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	changes := r.Bus.Watch(ctx, r.RunnerID)
	timer := time.NewTimer(localTurnHeartbeatTick)
	defer timer.Stop()
	nextHeartbeat := time.Now().Add(localTurnHeartbeatTick)
	leaseUntil := r.ExpiresAt
	if leaseUntil.IsZero() {
		leaseUntil = time.Now().Add(5 * time.Minute)
	}
	var assistant strings.Builder
	var finished *sessionevents.ACPEvent
	appendEvents := func(batch []cloudsync.LocalTurnEvent) error {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		until, err := r.Cloud.AppendLocalTurnEvents(ctx, r.Ref, batch)
		if err == nil {
			nextHeartbeat = time.Now().Add(localTurnHeartbeatTick)
			if !until.IsZero() {
				leaseUntil = until
			}
		}
		return err
	}
	for {
		if finished == nil {
			select {
			case finished = <-r.Finished:
			default:
			}
		}
		select {
		case <-changes:
		default:
		}
		events, err := r.Events.LoadSessionEventsAfter(r.RunnerID, r.Cursor)
		for err == nil && len(events) > 0 {
			var batch []cloudsync.LocalTurnEvent
			var consumed, size int
			for _, event := range events[:min(len(events), localTurnBatchSize)] {
				if item, ok := r.event(event); ok {
					if size > 0 && size+len(item.Payload) > localTurnBatchBytes {
						break
					}
					size += len(item.Payload)
					batch = append(batch, item)
				}
				consumed++
			}
			if len(batch) > 0 {
				if err = appendEvents(batch); err != nil {
					break
				}
			}
			for _, event := range events[:consumed] {
				if event.Type == protocol.TypeACPMessage && (event.ACP == nil || event.ACP.ID == r.RunnerID) {
					assistant.WriteString(event.Content)
				}
			}
			r.Cursor = events[consumed-1].Seq
			events = events[consumed:]
		}
		if err == nil && !time.Now().Before(nextHeartbeat) {
			err = appendEvents(nil)
		}
		if err != nil {
			fenced := errors.Is(err, cloudsync.ErrTurnFenced)
			if fenced || time.Now().After(leaseUntil) {
				if finished == nil {
					r.Cancel()
				}
				if !fenced {
					r.Log.Warn("local Cloud turn lease expired", "thread", r.Ref.ThreadID, "error", err)
				}
				return
			}
			time.Sleep(time.Second)
			continue
		}
		if finished == nil {
			timer.Reset(time.Until(nextHeartbeat))
			select {
			case finished = <-r.Finished:
			case <-changes:
				timer.Reset(min(localTurnFlushInterval, max(0, time.Until(nextHeartbeat))))
				select {
				case finished = <-r.Finished:
				case <-timer.C:
				}
			case <-timer.C:
			}
			timer.Stop()
			continue
		}
		status := "completed"
		switch finished.State {
		case acp.StateFailed:
			status = "failed"
		case acp.StateCancelled, acp.StateInterrupted:
			status = "interrupted"
		}
		text := finished.Assistant
		if text == "" {
			text = assistant.String()
		}
		r.Complete(cloudsync.CompleteLocalTurnRequest{
			Status: status, AssistantText: text, ErrorMessage: finished.Error, NativeThreadID: finished.SessionID,
		})
		return
	}
}

func (r Relay) Complete(req cloudsync.CompleteLocalTurnRequest) {
	var err error
	for attempt := range 3 {
		if attempt > 0 {
			time.Sleep(time.Duration(1<<attempt) * 200 * time.Millisecond)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err = r.Cloud.CompleteLocalTurn(ctx, r.Ref, req)
		cancel()
		if err == nil || errors.Is(err, cloudsync.ErrTurnFenced) {
			return
		}
		var upstream *cloudsync.UpstreamError
		if errors.As(err, &upstream) && upstream.StatusCode < 500 {
			break
		}
	}
	r.Log.Warn("complete local Cloud turn", "thread", r.Ref.ThreadID, "error", err)
}

func (r Relay) event(event protocol.Event) (cloudsync.LocalTurnEvent, bool) {
	switch event.Type {
	case InputEventType:
		return cloudsync.LocalTurnEvent{
			Type: "user_message", Payload: json.RawMessage(event.Content), IdempotencyKey: strconv.FormatInt(event.Seq, 10),
		}, true
	case protocol.TypeACPMessage, protocol.TypeACPThought, protocol.TypeArtifact, protocol.TypeGoalUpdate,
		protocol.TypeGoalClear, protocol.TypeAgentTask, protocol.TypeAgentSession, protocol.TypeProviderSubagent,
		protocol.TypeMCPApp, protocol.TypeLoopCreated, protocol.TypeSideChatMessage,
		"acp", "acp_tool", "acp_image", "acp_citations", "permission_request", "permission_response", "plan_update", "proposed_plan":
	default:
		return cloudsync.LocalTurnEvent{}, false
	}
	event.SessionID = r.Ref.ThreadID
	if event.ACP != nil {
		frame := *event.ACP
		event.ACP = &frame
		if event.ACP.ID == r.RunnerID {
			event.ACP.ID = r.Ref.ThreadID
		}
		if event.ACP.ParentID == r.RunnerID {
			event.ACP.ParentID = r.Ref.ThreadID
		}
	}
	if event.Permission != nil {
		permission := *event.Permission
		if permission.SessionID == r.RunnerID {
			permission.SessionID = r.Ref.ThreadID
		}
		if permission.VaultApproval != nil || permission.VaultRequest != nil {
			return cloudsync.LocalTurnEvent{}, false
		}
		event.Permission = &permission
	}
	if event.AgentSession != nil && event.AgentSession.Auth != nil {
		state := *event.AgentSession
		state.Auth = nil
		event.AgentSession = &state
	}
	if event.Goal != nil && event.Goal.ThreadID == r.RunnerID {
		goal := *event.Goal
		goal.ThreadID = r.Ref.ThreadID
		event.Goal = &goal
	}
	if event.ProviderSubagent != nil && event.ProviderSubagent.ParentID == r.RunnerID {
		subagent := *event.ProviderSubagent
		subagent.ParentID = r.Ref.ThreadID
		event.ProviderSubagent = &subagent
	}
	event.SourceSeq = cmp.Or(event.SourceSeq, event.Seq)
	payload, err := json.Marshal(event)
	if err != nil {
		r.Log.Warn("encode local turn event", "thread", r.Ref.ThreadID, "seq", event.Seq, "error", err)
		return cloudsync.LocalTurnEvent{}, false
	}
	return cloudsync.LocalTurnEvent{
		Type: event.Type, Payload: payload, ProjectionKey: event.ProjectionKey,
		IdempotencyKey: strconv.FormatInt(event.Seq, 10),
	}, true
}
