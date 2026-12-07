package cloudlocal

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const (
	localTurnFlushInterval = 150 * time.Millisecond
	localTurnHeartbeatTick = 15 * time.Second
	localTurnBatchSize     = 50
)

type LeaseAPI interface {
	AppendLocalTurnEvents(context.Context, cloudsync.LocalTurnRef, []cloudsync.LocalTurnEvent) (time.Time, error)
	CompleteLocalTurn(context.Context, cloudsync.LocalTurnRef, cloudsync.CompleteLocalTurnRequest) error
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
	changes := r.Bus.Watch(ctx, r.RunnerID, sessionevents.TypeACPMessage, sessionevents.TypeACPThought, "acp_tool", "acp", sessionevents.TypeArtifact)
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
			n := min(len(events), localTurnBatchSize)
			var batch []cloudsync.LocalTurnEvent
			var text strings.Builder
			for _, event := range events[:n] {
				batch = append(batch, convertSessionEventForCloudLocalTurn(r.Ref.TurnID, event, &text)...)
			}
			if len(batch) > 0 {
				if err = appendEvents(batch); err != nil {
					break
				}
				assistant.WriteString(text.String())
			}
			r.Cursor = events[n-1].Seq
			events = events[n:]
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

func convertSessionEventForCloudLocalTurn(turnID string, ev sessionevents.Event, assistantBuf *strings.Builder) []cloudsync.LocalTurnEvent {
	var idemp string
	if ev.Seq > 0 {
		idemp = fmt.Sprintf("local:%s:%d", turnID, ev.Seq)
	}
	switch ev.Type {
	case sessionevents.TypeACPMessage:
		if ev.Content == "" {
			return nil
		}
		assistantBuf.WriteString(ev.Content)
		payload, _ := json.Marshal(map[string]any{"text": ev.Content})
		return []cloudsync.LocalTurnEvent{{Type: "assistant_delta", Payload: payload, IdempotencyKey: idemp}}
	case sessionevents.TypeACPThought:
		if ev.ACP == nil || ev.ACP.Thought == "" {
			return nil
		}
		payload, _ := json.Marshal(map[string]any{"text": ev.ACP.Thought})
		return []cloudsync.LocalTurnEvent{{Type: "thinking_delta", Payload: payload, IdempotencyKey: idemp}}
	case "acp_tool":
		if ev.ACP == nil || len(ev.ACP.ToolCalls) == 0 {
			return nil
		}
		out := make([]cloudsync.LocalTurnEvent, 0, len(ev.ACP.ToolCalls))
		for i, call := range ev.ACP.ToolCalls {
			evType := "tool_call"
			if call.Status == "completed" || call.Status == "failed" {
				evType = "tool_result"
			}
			tool := call.ToolName
			if tool == "" {
				tool = call.Title
			}
			body := map[string]any{
				"call_id": call.ID,
				"tool":    tool,
				"title":   call.Title,
				"kind":    call.Kind,
				"status":  call.Status,
			}
			if len(call.RawInput) > 0 {
				body["arguments"] = call.RawInput
			}
			if len(call.Content) > 0 {
				var texts []string
				for _, c := range call.Content {
					if c.Text != "" {
						texts = append(texts, c.Text)
					}
				}
				if len(texts) > 0 {
					body["output"] = strings.Join(texts, "\n")
				}
			}
			payload, _ := json.Marshal(body)
			key := idemp
			if key != "" && i > 0 {
				key = fmt.Sprintf("%s:%d", key, i)
			}
			out = append(out, cloudsync.LocalTurnEvent{
				Type:           evType,
				Payload:        payload,
				ProjectionKey:  ev.ProjectionKey,
				IdempotencyKey: key,
			})
		}
		return out
	case "acp":
		if ev.ACP == nil || ev.ACP.Plan == nil {
			return nil
		}
		payload, _ := json.Marshal(map[string]any{"entries": ev.ACP.Plan})
		return []cloudsync.LocalTurnEvent{{Type: "plan_update", Payload: payload, ProjectionKey: ev.ProjectionKey, IdempotencyKey: idemp}}
	case sessionevents.TypeArtifact:
		if ev.Artifact == nil {
			return nil
		}
		payload, _ := json.Marshal(ev.Artifact)
		return []cloudsync.LocalTurnEvent{{Type: "artifact", Payload: payload, ProjectionKey: ev.ProjectionKey, IdempotencyKey: idemp}}
	default:
		return nil
	}
}
