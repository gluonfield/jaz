package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type chatStreamEvent struct {
	Type              string    `json:"type"`
	Delta             string    `json:"delta,omitempty"`
	Reasoning         string    `json:"reasoning,omitempty"`
	ToolName          string    `json:"tool_name,omitempty"`
	Error             string    `json:"error,omitempty"`
	At                time.Time `json:"at"`
	TranscriptOmitted bool      `json:"transcript_omitted,omitempty"`
}

func writeChatStreamEvent(w http.ResponseWriter, flusher http.Flusher, event chatStreamEvent) {
	data, err := json.Marshal(event)
	if err != nil {
		return
	}
	_, _ = fmt.Fprintf(w, "event: %s\n", event.Type)
	_, _ = fmt.Fprintf(w, "data: %s\n\n", data)
	flusher.Flush()
}

var errACPTurnRunning = errors.New("session is already running")

func (s *Server) streamACPSession(w http.ResponseWriter, flusher http.Flusher, clientCtx context.Context, session storage.Session, input acp.SendRequest) {
	if s.ACP == nil {
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "error", Error: "acp manager is not configured"})
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "done"})
		return
	}

	compact := isACPCompactCommand(input.Message)
	followUp := !compact && s.sessionRuntimeRunning(session)
	var err error
	if compact {
		session, err = s.beginACPTurn(clientCtx, session, "Compact")
	} else {
		err = s.ensureManagedWorktree(clientCtx, session)
	}
	if err != nil {
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "error", Error: err.Error()})
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "done"})
		return
	}
	ctx, stop := context.WithCancel(clientCtx)
	defer stop()
	var changes <-chan sessionevents.Event
	if s.Events != nil && !followUp {
		changes = s.Events.Watch(ctx, session.ID, "acp", "acp_tool", sessionevents.TypeACPMessage, sessionevents.TypeACPThought, sessionevents.TypeSession, sessionevents.TypeTurnFinished)
	}
	releaseStream := s.ACP.RetainStream(session.ID)
	defer releaseStream()
	startCtx, cancelStart := serverACPBootstrapContextFrom(clientCtx)
	var job acp.Job
	if compact {
		job, err = s.ACP.Compact(startCtx, acp.CompactRequest{Session: session.ID})
	} else {
		job, err = s.sendChatPrompt(startCtx, input)
	}
	cancelStart()
	if err != nil {
		sendErr := acpSendError(session, err)
		s.logger().Error("acp send failed", "session", session.ID, "error", sendErr)
		if compact {
			s.setSessionError(session, sendErr.Error())
		}
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "error", Error: sendErr.Error()})
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "done"})
		return
	}
	s.publishMessagesChanged(session.ID)
	writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "accepted", TranscriptOmitted: compact})
	if followUp {
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "done"})
		return
	}

	stream := acp.StreamViewFromJob(job)
	emittedAssistant := 0
	emittedThought := 0
	seenTools := map[string]struct{}{}

	for {
		emitACPStream(w, flusher, stream, &emittedAssistant, &emittedThought, seenTools)
		if stream.State == acp.StateFailed {
			writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "error", Error: stream.Error})
			writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "done"})
			return
		}
		if isACPTerminal(stream.State) {
			writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "done"})
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-changes:
		}
		stream, err = s.ACP.StreamStatus(session.ID)
		if err != nil {
			s.setSessionError(session, err.Error())
			writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "error", Error: err.Error()})
			writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "done"})
			return
		}
	}
}

func (s *Server) sendChatPrompt(ctx context.Context, input acp.SendRequest) (acp.Job, error) {
	unlock := s.lockSession(promptAdmissionKey(input.Session))
	defer func() {
		unlock()
		s.drainQueueSoon(input.Session)
	}()
	return s.ACP.SendNow(ctx, input)
}

func (s *Server) beginACPTurn(ctx context.Context, session storage.Session, message string) (storage.Session, error) {
	unlock := s.lockSession(session.ID)
	defer unlock()

	current, err := s.Store.LoadSession(session.ID)
	if err != nil {
		return session, err
	}
	session = current
	if session.Status == storage.StatusRunning || s.sessionRuntimeRunning(session) {
		return session, errACPTurnRunning
	}
	if err := s.ensureManagedWorktree(ctx, session); err != nil {
		return session, err
	}
	// The agent may have begun a run of its own since the check; the claim
	// leaves that run the thread, and the caller steers the message into it.
	claimed, err := s.Store.ClaimTurn(session.ID, storage.Turn{})
	if err != nil {
		return session, err
	}
	if !claimed {
		return session, errACPTurnRunning
	}
	markSessionRunning(&session)
	if session.Title == "" {
		session.Title = titleFromMessage(message)
	}
	if err := s.Store.SaveSession(session); err != nil {
		return session, err
	}
	s.TitleThread(session, message)
	s.publishSessionChanged(session.ID)
	return session, nil
}

func emitACPStream(w http.ResponseWriter, flusher http.Flusher, stream acp.StreamView, emittedAssistant, emittedThought *int, seenTools map[string]struct{}) {
	for _, call := range stream.Tools {
		key := firstNonEmpty(call.ID, call.Title)
		if key == "" {
			continue
		}
		if _, ok := seenTools[key]; ok {
			continue
		}
		seenTools[key] = struct{}{}
		writeChatStreamEvent(w, flusher, chatStreamEvent{
			Type:     "tool_call",
			ToolName: firstNonEmpty(call.Title, call.ID),
		})
	}
	if *emittedAssistant < len(stream.Assistant) {
		delta := stream.Assistant[*emittedAssistant:]
		*emittedAssistant = len(stream.Assistant)
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "delta", Delta: delta})
	}
	if *emittedThought < len(stream.Thought) {
		delta := stream.Thought[*emittedThought:]
		*emittedThought = len(stream.Thought)
		writeChatStreamEvent(w, flusher, chatStreamEvent{Type: "reasoning", Reasoning: delta})
	}
}

func isACPTerminal(state string) bool {
	return state == acp.StateIdle || state == acp.StateCancelled
}

func acpSendError(session storage.Session, err error) error {
	if strings.Contains(err.Error(), "active acp session not found") {
		return fmt.Errorf("acp session %q (%s) could not be resumed: %v", session.Slug, session.ID, err)
	}
	return err
}
