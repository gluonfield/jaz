package acp

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz/backend/internal/filepathx"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (m *Manager) runPrompt(ctx context.Context, job *jobState, prompt acpschema.PromptRequest, queued ...acpschema.PromptRequest) {
	job.turnMu.Lock()
	defer job.turnMu.Unlock()

	done := job.turnDone()
	if done == nil {
		done = job.startTurn(CompletionInline, false, false)
	}

	peer := m.peer(job.ID)
	if peer == nil {
		m.failTurn(job, fmt.Errorf("acp peer is not active"))
		m.finishTurn(done, job)
		return
	}
	m.runPromptCall(ctx, job, done, prompt)
	for _, pending := range queued {
		select {
		case <-done:
			return
		default:
			m.runPromptCall(ctx, job, done, pending)
		}
	}
}

func (m *Manager) runPromptCall(ctx context.Context, job *jobState, done chan struct{}, req acpschema.PromptRequest) {
	peer := m.peer(job.ID)
	if peer == nil {
		m.failPromptCall(done, job, fmt.Errorf("acp peer is not active"))
		return
	}
	m.withACPTranscriptBarrier(job.eventView(), nil)
	raw, err := peer.Call(ctx, acpschema.AgentMethodSessionPrompt, req)
	if err != nil {
		if jsonrpc.IsClosed(err) && !errors.Is(err, context.Canceled) {
			err = m.waitServeErr(peer, err)
		}
		m.failPromptCall(done, job, err)
		return
	}
	var resp struct {
		StopReason string             `json:"stopReason"`
		Meta       sessionFailureMeta `json:"_meta"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		m.failPromptCall(done, job, err)
		return
	}
	m.recordRawUsage(job, raw)
	m.completePromptCall(done, job, resp.StopReason, resp.Meta.terminal())
}

// retryPrompt continues a turn a provider failure ended once its wait ends,
// unless the turn is stopped first. The continuation asks the agent to go on
// rather than resending the prompt, whose work may already be done.
func (m *Manager) retryPrompt(job *jobState, done chan struct{}, wait context.Context) {
	<-wait.Done()
	job.mu.Lock()
	turn := job.turn
	if turn == nil || turn.done != done {
		job.mu.Unlock()
		return
	}
	stopped := turn.endRetryWait()
	job.Error = ""
	job.mu.Unlock()
	if stopped {
		m.completePromptCall(done, job, StopReasonCancelled, nil)
		return
	}
	m.publishACPStatus(job.eventView())
	req, err := m.promptRequest(job, interruptedTurnContinuation, nil)
	if err != nil {
		m.failPromptCall(done, job, err)
		return
	}
	m.runPromptCall(context.Background(), job, done, req)
}

// completePromptCall records how a prompt call ended. A failure the agent
// offers to retry keeps the turn running for another prompt call, sent once
// its wait passes.
func (m *Manager) completePromptCall(done chan struct{}, job *jobState, stopReason string, failure *sessionFailure) {
	job.mu.Lock()
	turn := job.turn
	if turn == nil || turn.done != done || turn.promptCalls == 0 {
		job.mu.Unlock()
		return
	}
	failure, turn.agentFailure = cmp.Or(failure, turn.agentFailure), nil
	if failure != nil {
		turn.promptFailure = failure
		turn.failureStopReason = stopReason
	}
	// A stop is read under the lock that starts a retry wait, so it either
	// keeps the turn from waiting or finds the wait to end.
	cancelRequested := turn.cancelRequested
	state := StateIdle
	errMessage := ""
	if cancelRequested {
		stopReason = turn.cancelReason
		state = stoppedTurnState(stopReason)
	} else if turn.interactiveErr != nil {
		state = StateFailed
		errMessage = turn.interactiveErr.Error()
	} else if stopReason == StopReasonCancelled {
		state = StateCancelled
	}
	turn.promptCalls--
	remaining := turn.promptCalls
	if remaining > 0 && !cancelRequested {
		handoff := turn.promptHandoff
		turn.promptHandoff = nil
		job.UpdatedAt = time.Now().UTC()
		job.mu.Unlock()
		if handoff != nil {
			close(handoff)
		}
		m.log.Info("acp prompt handed off", "session", job.ID, "remaining_prompt_calls", remaining)
		return
	}
	turn.promptCalls = 0
	failure = turn.promptFailure
	switch {
	case cancelRequested || state != StateIdle:
	case failure != nil:
		// The retry is recorded before it waits, so a restart resumes the turn
		// with the retries it used; one that cannot be recorded is not made.
		if delay, ok := turn.retryDelay(*failure); ok && job.ActiveOperation == "" && m.recordRetry(job, turn.retries+1) {
			turn.promptFailure = nil
			wait := turn.waitToRetry(delay)
			job.Error = retryNotice(*failure, delay, turn.retries)
			job.UpdatedAt = time.Now().UTC()
			job.mu.Unlock()
			m.log.Warn("acp turn failed; retrying", "session", job.ID, "failure", failure.Title, "delay", delay)
			m.publishACPStatus(job.eventView())
			go m.retryPrompt(job, done, wait)
			return
		}
		state = StateFailed
		errMessage = failure.message()
	case stopReason == StopReasonEndTurn && job.ActiveOperation != ActiveOperationCompact && !turn.allowSilence && !hasVisibleTurnResult(job):
		state = StateFailed
		errMessage = "Agent ended the turn without producing a message, plan, or tool activity."
	}
	job.State = state
	job.StopReason = stopReason
	job.Error = errMessage
	job.UpdatedAt = time.Now().UTC()
	job.mu.Unlock()
	m.log.Info("acp turn finished", "session", job.ID, "state", state, "stop_reason", stopReason)
	if state == StateIdle && stopReason != StopReasonParked && m.TurnEnding != nil {
		m.TurnEnding(job.Snapshot())
	}
	m.publishACPStatus(job.eventView())
	m.appendAssistantMessage(job)
	m.finishTurn(done, job)
}

func (m *Manager) recordRetry(job *jobState, retries int) bool {
	err := m.store.SetTurnRetries(job.ID, retries)
	if err != nil {
		m.log.Error("record turn retry", "session", job.ID, "error", err)
	}
	return err == nil
}

func hasVisibleTurnResult(job *jobState) bool {
	return strings.TrimSpace(job.Assistant) != "" || len(job.ToolCalls) > 0 || len(job.Plan) > 0
}

func (m *Manager) failSteerCall(done chan struct{}, job *jobState, err error) {
	job.mu.Lock()
	turn := job.turn
	if turn == nil || turn.done != done || turn.promptCalls == 0 {
		job.mu.Unlock()
		return
	}
	if turn.promptCalls == 1 {
		failure, reason := turn.promptFailure, turn.failureStopReason
		if failure != nil {
			job.mu.Unlock()
			m.completePromptCall(done, job, reason, failure)
		} else {
			turn.promptCalls = 0
			job.mu.Unlock()
			m.failTurn(job, err)
			m.finishTurn(done, job)
		}
		return
	}
	turn.promptCalls--
	job.Error = acpTurnErrorMessage(err)
	job.UpdatedAt = time.Now().UTC()
	job.mu.Unlock()
	m.log.Warn("acp steering failed", "session", job.ID, "error", err)
	m.publishACPStatus(job.eventView())
}

func (m *Manager) failPromptCall(done chan struct{}, job *jobState, err error) {
	job.mu.Lock()
	turn := job.turn
	if turn == nil || turn.done != done || turn.promptCalls == 0 {
		job.mu.Unlock()
		return
	}
	if turn.interactiveErr != nil {
		err = turn.interactiveErr
	}
	if shouldCompleteClosedGrokPrompt(job, turn, err) {
		stopReason := turn.grokStopReason
		job.mu.Unlock()
		m.completePromptCall(done, job, stopReason, nil)
		return
	}
	turn.promptCalls = 0
	job.mu.Unlock()
	m.failTurn(job, err)
	m.finishTurn(done, job)
}

func shouldCompleteClosedGrokPrompt(job *jobState, turn *activeTurn, err error) bool {
	if job.steerMethod != steerGrokInterject || turn.grokStopReason == "" {
		return false
	}
	if !jsonrpc.IsClosed(err) && !errors.Is(err, io.EOF) {
		return false
	}
	return hasVisibleTurnResult(job)
}

func (m *Manager) finishTurn(done chan struct{}, job *jobState) {
	job.mu.Lock()
	turn := job.turn
	if turn == nil || turn.done != done {
		job.mu.Unlock()
		return
	}
	turn.closeFirstPromptSent()
	job.finishing = done
	job.turn = nil
	completion := turn.completion
	planRequested := turn.planRequested
	parentVisible := job.ParentVisible
	job.mu.Unlock()
	origin := "unknown"
	if current := job.Snapshot(); current.State == StateIdle && current.StopReason == StopReasonEndTurn {
		origin = "turn_cleanup"
	}
	m.cancelPendingPermissions(job.ID, origin)
	m.resolveDanglingToolCalls(job)
	snapshot := job.Snapshot()
	event := eventViewFromJob(snapshot)
	if snapshot.State == StateIdle || snapshot.State == StateFailed || snapshot.State == StateCancelled {
		if snapshot.StopReason != StopReasonServerShutdown {
			m.touchAttention(surfaceSessionIDs(event)...)
		}
	}
	if m.TurnFinished != nil {
		m.TurnFinished(context.Background(), snapshot)
	}
	job.mu.Lock()
	job.finishing = nil
	if done != nil {
		close(done)
	}
	job.mu.Unlock()
	if completion.propagates() && parentVisible && !planRequested && snapshot.StopReason != StopReasonServerShutdown && snapshot.StopReason != StopReasonParked && m.Done != nil {
		go m.Done(context.Background(), snapshot)
	}
	if m.jobByID(job.ID) == job {
		m.discardTurnResultWhenReleased(job)
		m.replayDeferred(job)
	}
}

func (m *Manager) attachmentResourceResolver(job *jobState) (attachmentResourceResolver, error) {
	cfg, ok, err := m.configuredAgent(job.ACPAgent)
	if err != nil {
		return attachmentResourceResolver{}, err
	}
	if !ok {
		return attachmentResourceResolver{}, fmt.Errorf("acp agent %q is not configured", job.ACPAgent)
	}
	return attachmentResourceResolver{localFiles: strings.TrimSpace(cfg.URL) == "" && !cfg.BuiltinBridge}, nil
}

type attachmentResourceResolver struct {
	localFiles bool
}

var localAttachmentResources = attachmentResourceResolver{localFiles: true}

func (m *Manager) promptRequest(job *jobState, message string, attachments []storage.Attachment) (acpschema.PromptRequest, error) {
	resolver := localAttachmentResources
	if len(attachments) > 0 {
		var err error
		resolver, err = m.attachmentResourceResolver(job)
		if err != nil {
			return acpschema.PromptRequest{}, err
		}
	}
	prompt, err := promptContentBlocks(message, attachments, resolver)
	if err != nil {
		return acpschema.PromptRequest{}, err
	}
	return acpschema.PromptRequest{
		SessionID: acpschema.SessionID(job.ACPSession),
		Prompt:    prompt,
	}, nil
}

func (r attachmentResourceResolver) URI(attachment storage.Attachment) (string, error) {
	serverPath := strings.TrimSpace(attachment.ServerPath)
	if serverPath != "" {
		if r.localFiles {
			return filepathx.FileURI(serverPath), nil
		}
		if uri := strings.TrimSpace(attachment.URI); uri != "" && !strings.HasPrefix(strings.ToLower(uri), "file:") {
			return uri, nil
		}
		return "", fmt.Errorf("attachment %q is server-local; remote ACP attachment resources are not supported yet", attachment.Name)
	}
	if uri := strings.TrimSpace(attachment.URI); uri != "" {
		return uri, nil
	}
	return "", fmt.Errorf("attachment %q has no resource URI", attachment.Name)
}

func promptContentBlocks(message string, attachments []storage.Attachment, resolver attachmentResourceResolver) ([]acpschema.ContentBlock, error) {
	out := make([]acpschema.ContentBlock, 0, 1+len(attachments))
	if strings.TrimSpace(message) != "" {
		var err error
		out, err = appendTextBlock(out, message)
		if err != nil {
			return nil, err
		}
	}
	for _, attachment := range attachments {
		uri, err := resolver.URI(attachment)
		if err != nil {
			return nil, err
		}
		block := acpschema.ResourceLinkContentBlock{
			Kind: acpschema.ContentBlockResourceLink,
			ResourceLink: acpschema.ResourceLink{
				Name:     attachment.Name,
				URI:      uri,
				MimeType: attachment.MimeType,
				Size:     attachment.Size,
			},
		}
		raw, err := marshalContentBlock(block)
		if err != nil {
			return nil, err
		}
		out = append(out, raw)
	}
	return out, nil
}

func appendTextBlock(out []acpschema.ContentBlock, text string) ([]acpschema.ContentBlock, error) {
	block, err := marshalContentBlock(acpschema.TextContentBlock{
		Kind:        acpschema.ContentBlockText,
		TextContent: acpschema.TextContent{Text: text},
	})
	if err != nil {
		return nil, err
	}
	return append(out, block), nil
}

func marshalContentBlock(block any) (acpschema.ContentBlock, error) {
	data, err := json.Marshal(block)
	if err != nil {
		return nil, err
	}
	return acpschema.ContentBlock(data), nil
}

func (m *Manager) failTurn(job *jobState, err error) {
	if reason, ok := job.cancelReason(); ok {
		job.setState(stoppedTurnState(reason), reason, "")
		m.log.Info("acp turn stopped", "session", job.ID, "stop_reason", reason)
	} else {
		if serveErr := m.serveErr(job.ID); serveErr != nil && errors.Is(err, jsonrpc.ErrClosed) {
			err = serveErr
		}
		message := acpTurnErrorMessage(err)
		job.setState(StateFailed, "", message)
		m.log.Error("acp turn failed", "session", job.ID, "error", err)
	}
	m.publishACPStatus(job.eventView())
}

func acpTurnErrorMessage(err error) string {
	var rpcErr *jsonrpc.Error
	if !errors.As(err, &rpcErr) {
		return err.Error()
	}
	message := jsonRPCErrorDataMessage(rpcErr.Data)
	if trimmed := strings.TrimSpace(rpcErr.Message); message == "" && trimmed != "Internal error" {
		message = trimmed
	}
	if message == "" {
		return err.Error()
	}
	if rpcErr.Code == int(acpschema.ErrorCode32000) {
		return signInHint + ": " + message
	}
	return message
}

func jsonRPCErrorDataMessage(raw json.RawMessage) string {
	if len(bytes.TrimSpace(raw)) == 0 {
		return ""
	}
	var data struct {
		Message json.RawMessage `json:"message"`
		Error   json.RawMessage `json:"error"`
	}
	if json.Unmarshal(raw, &data) == nil && (len(data.Message) > 0 || len(data.Error) > 0) {
		if message := jsonErrorMessage(data.Message); message != "" {
			return message
		}
		if message := jsonErrorMessage(data.Error); message != "" {
			return message
		}
	}
	return jsonErrorMessage(raw)
}

func jsonErrorMessage(raw json.RawMessage) string {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return ""
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		text = strings.TrimSpace(text)
		if nested := jsonErrorMessage(json.RawMessage(text)); nested != "" {
			return nested
		}
		return text
	}
	if raw[0] != '{' {
		return ""
	}
	var payload struct {
		Message string `json:"message"`
		Error   struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &payload) != nil {
		return ""
	}
	if message := strings.TrimSpace(payload.Error.Message); message != "" {
		return message
	}
	return strings.TrimSpace(payload.Message)
}

// A cancelled or failed turn leaves the agent's in-flight tool calls without
// terminal updates; resolve them so they don't render as running forever.
func (m *Manager) resolveDanglingToolCalls(job *jobState) {
	job.mu.Lock()
	state := job.State
	if state != StateCancelled && state != StateFailed && job.StopReason != StopReasonParked {
		job.mu.Unlock()
		return
	}
	status := "cancelled"
	if state == StateFailed {
		status = "failed"
	}
	now := time.Now().UTC()
	var updated []sessionevents.ACPToolCall
	for id, call := range job.toolByID {
		if terminalToolStatus(call.Status) {
			continue
		}
		call.Status = status
		call.UpdatedAt = now
		job.toolByID[id] = call
		updated = append(updated, call)
	}
	if len(updated) == 0 {
		job.mu.Unlock()
		return
	}
	job.ToolCalls = sortedToolCalls(job.toolByID)
	job.UpdatedAt = now
	job.LastEventAt = now
	sessionID := job.ID
	job.mu.Unlock()
	m.log.Info("resolved dangling tool calls", "session", sessionID, "count", len(updated), "status", status)
	for _, call := range updated {
		m.publishACPTool(job.eventView(), call)
	}
}

func terminalToolStatus(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "completed", "complete", "failed", "cancelled", "canceled":
		return true
	}
	return false
}

func (m *Manager) appendAssistantMessage(job *jobState) {
	job.mu.Lock()
	if job.turn != nil && job.turn.planRequested {
		job.mu.Unlock()
		return
	}
	if job.savedAssistantLen >= len(job.Assistant) {
		job.mu.Unlock()
		return
	}
	content := job.Assistant[job.savedAssistantLen:]
	job.savedAssistantLen = len(job.Assistant)
	sessionID := job.ID
	job.mu.Unlock()
	if strings.TrimSpace(content) == "" {
		return
	}
	_ = m.store.AppendMessages(sessionID, provider.AssistantMessage(content, nil))
}
