package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/wins/jaz/backend/internal/acp"
	"github.com/wins/jaz/backend/internal/cloudsync"
	"github.com/wins/jaz/backend/internal/sessionevents"
)

const (
	localTurnFlushInterval = 150 * time.Millisecond
	localTurnHeartbeatTick = 15 * time.Second
	localTurnBatchSize     = 50
)

func (s *Server) syncCloudLocalTurn(bridge cloudLocalTurnBridge, workspace, threadID string, turn cloudsync.StartLocalTurnResponse, cursor int64, active *activeCloudLocalTurn) {
	defer s.activeLocalTurns.CompareAndDelete(cloudLocalKey(workspace, threadID), active)
	ticker := time.NewTicker(localTurnFlushInterval)
	defer ticker.Stop()
	lastPush := time.Now()
	var assistant strings.Builder
	var finished *sessionevents.ACPEvent
	for {
		select {
		case finished = <-active.finished:
		case <-ticker.C:
		}
		events, err := s.Store.LoadSessionEventsAfter(active.runnerID, cursor)
		flush := func(batch []cloudsync.LocalTurnEvent) error {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			_, err := bridge.AppendLocalTurnEvents(ctx, workspace, threadID, turn.Turn.ID, cloudsync.AppendLocalTurnEventsRequest{
				TurnEpoch: turn.TurnEpoch, Events: batch,
			})
			if err == nil {
				lastPush = time.Now()
			}
			return err
		}
		for err == nil && len(events) > 0 {
			n := min(len(events), localTurnBatchSize)
			next := events[:n]
			var batch []cloudsync.LocalTurnEvent
			var text strings.Builder
			for _, ev := range next {
				batch = append(batch, convertSessionEventForCloudLocalTurn(turn.Turn.ID, ev, &text)...)
			}
			if len(batch) > 0 {
				if err = flush(batch); err != nil {
					break
				}
				assistant.WriteString(text.String())
			}
			cursor = next[n-1].Seq
			events = events[n:]
		}
		if err == nil && time.Since(lastPush) >= localTurnHeartbeatTick {
			err = flush(nil)
		}
		if errors.Is(err, cloudsync.ErrTurnFenced) {
			if finished == nil {
				_, _ = s.ACP.Cancel(context.Background(), active.runnerID)
			}
			return
		}
		if err != nil {
			if time.Since(lastPush) > 5*time.Minute {
				if finished == nil {
					_, _ = s.ACP.Cancel(context.Background(), active.runnerID)
				}
				s.logger().Warn("local Cloud turn lease expired", "thread", threadID, "error", err)
				return
			}
			time.Sleep(time.Second)
			continue
		}
		if finished == nil {
			continue
		}
		status := "completed"
		switch finished.State {
		case acp.StateFailed:
			status = "failed"
		case acp.StateCancelled, acp.StateInterrupted:
			status = "interrupted"
		}
		s.completeCloudLocalTurn(bridge, workspace, threadID, turn, cloudsync.CompleteLocalTurnRequest{
			TurnEpoch: turn.TurnEpoch, Status: status, AssistantText: firstNonEmpty(finished.Assistant, assistant.String()),
			ErrorMessage: finished.Error, NativeThreadID: finished.SessionID,
		})
		return
	}
}

func (s *Server) completeCloudLocalTurn(bridge cloudLocalTurnBridge, workspace, threadID string, turn cloudsync.StartLocalTurnResponse, req cloudsync.CompleteLocalTurnRequest) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var err error
	for attempt := range 3 {
		if attempt > 0 {
			time.Sleep(time.Duration(1<<attempt) * 200 * time.Millisecond)
		}
		_, err = bridge.CompleteLocalTurn(ctx, workspace, threadID, turn.Turn.ID, req)
		if err == nil || errors.Is(err, cloudsync.ErrTurnFenced) {
			return
		}
		var upstream *cloudsync.UpstreamError
		if errors.As(err, &upstream) && upstream.StatusCode < 500 {
			break
		}
	}
	s.logger().Warn("complete local Cloud turn", "thread", threadID, "error", err)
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
			body := map[string]any{
				"call_id": call.ID,
				"tool":    firstNonEmpty(call.ToolName, call.Title),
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
