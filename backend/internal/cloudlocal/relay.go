package cloudlocal

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"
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
	localTurnHeartbeatTick = 3 * time.Second
	localTurnBatchSize     = 50
	localTurnBatchBytes    = 24 << 20
)

type LeaseAPI interface {
	AppendLocalTurnEvents(context.Context, cloudsync.LocalTurnRef, protocol.AppendLocalTurnEventsRequest) (time.Time, error)
	CompleteLocalTurn(context.Context, cloudsync.LocalTurnRef, protocol.CompleteLocalTurnRequest) error
}

const InputEventType = sessionevents.TypeCloudCommand

func InputEvent(id string) *protocol.Event {
	return &protocol.Event{Type: InputEventType, Content: id}
}

type Relay struct {
	Ref       cloudsync.LocalTurnRef
	ExpiresAt time.Time
	DeviceID  string
	Cursor    int64
	Finished  <-chan *sessionevents.ACPEvent
	Cancel    func()
	Events    storage.SessionEventStore
	Bus       *sessionevents.Bus
	Cloud     LeaseAPI
	Log       *log.Logger
}

// Each lease owns a slice of the runner's durable event log. After a restart
// replay from its boundary with the same event keys, never a second ACP prompt.
func (r *Relay) Restore(replayed bool) (*sessionevents.ACPEvent, error) {
	const marker = sessionevents.TypeCloudLease
	if replayed {
		events, err := r.Events.LoadSessionEvents(r.Ref.RunnerID)
		if err != nil {
			return nil, err
		}
		for i := len(events) - 1; i >= 0; i-- {
			if events[i].Type != marker {
				continue
			}
			if events[i].Content != r.Ref.TurnID {
				break
			}
			r.Cursor = events[i].Seq
			for _, ev := range events[i+1:] {
				if ev.Type == sessionevents.TypeTurnFinished && ev.Content == r.Ref.TurnID && ev.ACP != nil {
					return ev.ACP, nil
				}
			}
			return &sessionevents.ACPEvent{State: acp.StateInterrupted}, nil
		}
	}
	start := []sessionevents.Event{{Type: marker, Content: r.Ref.TurnID}}
	err := r.Events.AppendSessionEvents(r.Ref.RunnerID, start...)
	r.Cursor = start[0].Seq
	return nil, err
}

func (r Relay) Run() {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	changes := r.Bus.Watch(ctx, r.Ref.RunnerID)
	timer := time.NewTimer(localTurnHeartbeatTick)
	defer timer.Stop()
	nextHeartbeat := time.Now().Add(localTurnHeartbeatTick)
	leaseUntil := r.ExpiresAt
	if leaseUntil.IsZero() {
		leaseUntil = time.Now().Add(5 * time.Minute)
	}
	var handoff capture
	var finished *sessionevents.ACPEvent
	appendEvents := func(batch protocol.AppendLocalTurnEventsRequest) error {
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
		events, err := r.Events.LoadSessionEventsAfter(r.Ref.RunnerID, r.Cursor)
		for err == nil && len(events) > 0 {
			var batch protocol.AppendLocalTurnEventsRequest
			var consumed, size int
			for _, event := range events[:min(len(events), localTurnBatchSize)] {
				if event.Type == InputEventType {
					batch.AckIDs = append(batch.AckIDs, event.Content)
				} else if item, ok := r.event(event); ok {
					if size > 0 && size+len(item.Payload) > localTurnBatchBytes {
						break
					}
					size += len(item.Payload)
					batch.Events = append(batch.Events, item)
				}
				consumed++
			}
			if len(batch.Events)+len(batch.AckIDs) > 0 {
				if err = appendEvents(batch); err != nil {
					break
				}
			}
			for _, event := range events[:consumed] {
				if event.ACP == nil || event.ACP.ID == "" || event.ACP.ID == r.Ref.RunnerID {
					handoff.record(event)
				}
			}
			r.Cursor = events[consumed-1].Seq
			events = events[consumed:]
		}
		if err == nil && !time.Now().Before(nextHeartbeat) {
			err = appendEvents(protocol.AppendLocalTurnEventsRequest{})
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
		result := protocol.CompleteLocalTurnRequest{
			DeviceID: r.DeviceID, Status: status, ErrorMessage: finished.Error, NativeThreadID: finished.SessionID,
		}
		if status == "completed" {
			result.AssistantText = finished.Assistant
			result.Steps = handoff.steps
			if handoff.text.String() == finished.Assistant {
				result.Citations = handoff.citations
			}
		}
		r.ExpiresAt = leaseUntil
		r.Complete(result)
		return
	}
}

func (r Relay) Complete(req protocol.CompleteLocalTurnRequest) {
	var err error
	for attempt := 0; ; attempt++ {
		if attempt > 0 {
			if time.Now().After(r.ExpiresAt) {
				break
			}
			time.Sleep(time.Duration(1<<min(attempt, 4)) * 200 * time.Millisecond)
		}
		// Completion can include a direct upload from this machine to Cloud storage.
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		err = r.Cloud.CompleteLocalTurn(ctx, r.Ref, req)
		cancel()
		if err == nil || errors.Is(err, cloudsync.ErrTurnFenced) {
			return
		}
		var upstream *cloudsync.UpstreamError
		if errors.As(err, &upstream) && upstream.StatusCode < 500 && upstream.StatusCode != 429 && upstream.StatusCode != 408 {
			break
		}
	}
	r.Log.Warn("complete local Cloud turn", "thread", r.Ref.ThreadID, "error", err)
}

func (r Relay) event(event protocol.Event) (protocol.LocalTurnEvent, bool) {
	if !protocol.IsLocalTurnFrame(event.Type) {
		return protocol.LocalTurnEvent{}, false
	}
	event.SessionID = r.Ref.ThreadID
	event.ProjectionKey = strings.ReplaceAll(event.ProjectionKey, r.Ref.RunnerID, r.Ref.ThreadID)
	if event.ACP != nil {
		frame := *event.ACP
		event.ACP = &frame
		frame.Images = slices.Clone(frame.Images)
		for i := range frame.Images {
			frame.Images[i].Path = ""
		}
		if event.ACP.ID == r.Ref.RunnerID {
			event.ACP.ID = r.Ref.ThreadID
		}
		if event.ACP.ParentID == r.Ref.RunnerID {
			event.ACP.ParentID = r.Ref.ThreadID
		}
	}
	if event.Permission != nil {
		permission := *event.Permission
		if permission.SessionID == r.Ref.RunnerID {
			permission.SessionID = r.Ref.ThreadID
		}
		if permission.VaultApproval != nil || permission.VaultRequest != nil {
			return protocol.LocalTurnEvent{}, false
		}
		event.Permission = &permission
	}
	if event.AgentSession != nil && event.AgentSession.Auth != nil {
		state := *event.AgentSession
		state.Auth = nil
		event.AgentSession = &state
	}
	if event.Goal != nil && event.Goal.ThreadID == r.Ref.RunnerID {
		goal := *event.Goal
		goal.ThreadID = r.Ref.ThreadID
		event.Goal = &goal
	}
	if event.ProviderSubagent != nil && event.ProviderSubagent.ParentID == r.Ref.RunnerID {
		subagent := *event.ProviderSubagent
		subagent.ParentID = r.Ref.ThreadID
		event.ProviderSubagent = &subagent
	}
	event.SourceSeq = cmp.Or(event.SourceSeq, event.Seq)
	payload, err := json.Marshal(event)
	if err != nil {
		r.Log.Warn("encode local turn event", "thread", r.Ref.ThreadID, "seq", event.Seq, "error", err)
		return protocol.LocalTurnEvent{}, false
	}
	return protocol.LocalTurnEvent{
		Type: event.Type, Payload: payload,
		IdempotencyKey: strconv.FormatInt(event.Seq, 10),
	}, true
}
