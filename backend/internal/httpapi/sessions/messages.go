package sessions

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/backend/internal/transcript"
	"github.com/gluonfield/jaz/protocol"
)

const (
	initialTurns = 14
	maxTurns     = 48
)

type CloudHistoryProxy interface {
	ActiveWorkspaceID() string
	ProxyThreadHistory(http.ResponseWriter, *http.Request) bool
}

type MessagesHandler struct {
	service *transcript.Service
	cloud   CloudHistoryProxy
}

type historyMetadata struct {
	Session sessionview.Response  `json:"session"`
	Outbox  []threads.OutboxEntry `json:"outbox,omitempty"`
}

type messagesResponse struct {
	*acpStateResponse
	historyMetadata
	Messages         []sessionview.Message          `json:"messages"`
	Events           []sessionview.EventResponse    `json:"events"`
	LatestEventSeq   int64                          `json:"latest_event_seq"`
	ACPMeta          map[string]transcript.Metadata `json:"acp_meta,omitempty"`
	ACPChildren      []acp.Job                      `json:"acp_children,omitempty"`
	ChildPermissions []sessionevents.ACPPermission  `json:"acp_child_permissions,omitempty"`
}

type acpStateResponse struct {
	ACPState           string                        `json:"acp_state"`
	ACPAssistant       string                        `json:"acp_assistant"`
	ACPThought         string                        `json:"acp_thought"`
	ACPModes           acp.ModeState                 `json:"acp_modes"`
	ACPPlan            []sessionevents.PlanEntry     `json:"acp_plan"`
	ACPToolCalls       []sessionevents.ACPToolCall   `json:"acp_tool_calls"`
	ACPPermissions     []sessionevents.ACPPermission `json:"acp_permissions"`
	ACPError           string                        `json:"acp_error"`
	ACPGoalRequested   bool                          `json:"acp_goal_requested"`
	ACPActiveOperation string                        `json:"acp_active_operation"`
	ACPLastEventAt     time.Time                     `json:"acp_last_event_at"`
	ACPLastToolAt      time.Time                     `json:"acp_last_tool_at"`
}

func NewMessagesHandler(service *transcript.Service) *MessagesHandler {
	return &MessagesHandler{service: service}
}

func (h *MessagesHandler) WithCloud(cloud CloudHistoryProxy) *MessagesHandler {
	copied := *h
	copied.cloud = cloud
	return &copied
}

func (h *MessagesHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.serveHistory(w, r, false)
}

func (h *MessagesHandler) CanonicalHistory(w http.ResponseWriter, r *http.Request) {
	if h.cloud != nil && h.cloud.ProxyThreadHistory(w, r) {
		return
	}
	h.serveHistory(w, r, true)
}

func (h *MessagesHandler) serveHistory(w http.ResponseWriter, r *http.Request, canonical bool) {
	started := time.Now()
	windowed := canonical || r.URL.Query().Has("after_seq")
	parse := pageRequest
	sessionID := r.PathValue("session")
	if windowed {
		parse = canonicalPageRequest
	}
	if canonical {
		sessionID = r.PathValue("id")
	}
	request, err := parse(r)
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	if h.cloud != nil && h.cloud.ActiveWorkspaceID() != storage.LocalWorkspaceID {
		httpapi.WriteError(w, http.StatusNotFound, storage.ErrSessionNotFound)
		return
	}
	view, err := h.service.Load(r.Context(), sessionID, request)
	if h.cloud != nil && h.cloud.ActiveWorkspaceID() != storage.LocalWorkspaceID {
		err = storage.ErrSessionNotFound
	}
	if err != nil {
		switch {
		case errors.Is(err, storage.ErrSessionNotFound):
			httpapi.WriteError(w, http.StatusNotFound, err)
		case errors.Is(err, storage.ErrTranscriptChanged):
			httpapi.WriteError(w, http.StatusConflict, err)
		default:
			httpapi.WriteError(w, http.StatusInternalServerError, err)
		}
		return
	}
	page := view.Page
	w.Header().Set("Server-Timing", fmt.Sprintf("session_history;dur=%.3f", time.Since(started).Seconds()*1000))
	if request.AfterSeq != nil {
		w.Header().Set("Cache-Control", "private, no-store")
	}
	response := messagesResponse{
		historyMetadata: historyMetadata{
			Session: sessionview.Public(view.Session),
			Outbox:  threads.Outbox(view.Session.QueuedMessages),
		},
		Messages: sessionview.Messages(page.Messages),
		Events:   sessionview.Events(page.Events), LatestEventSeq: page.LatestEventSeq,
		ACPMeta: view.Meta, ACPChildren: view.Children, ChildPermissions: view.ChildPermissions,
	}
	if view.Snapshot != nil {
		response.acpStateResponse = stateResponse(*view.Snapshot)
	}
	if windowed {
		writeHistory(w, r, response, page)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, struct {
		messagesResponse
		HasEarlier            bool  `json:"has_earlier"`
		BeforeMessageSeq      int64 `json:"before_message_seq,omitempty"`
		BeforeEventSeq        int64 `json:"before_event_seq,omitempty"`
		HistoryRevision       int64 `json:"history_revision"`
		HistoryTargetEventSeq int64 `json:"history_target_event_seq,omitempty"`
	}{response, page.HasEarlier, page.BeforeMessageSeq, page.BeforeEventSeq, page.HistoryRevision, page.HistoryTargetEventSeq})
}

func writeHistory(w http.ResponseWriter, r *http.Request, response messagesResponse, page storage.TranscriptPage) {
	response.Session.Backend = "local"
	metadata := response.historyMetadata
	metadata.Session.TranscriptCheckpoint = nil
	body, err := json.Marshal(metadata)
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	validators := page.HistoryCursor.Validators(body)
	if response.Messages == nil {
		response.Messages = []sessionview.Message{}
	}
	if response.acpStateResponse == nil {
		response.acpStateResponse = &acpStateResponse{}
	}
	body, err = json.Marshal(struct {
		messagesResponse
		protocol.HistoryCursor
		protocol.HistoryValidators
	}{response, page.HistoryCursor, validators})
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	tag := protocol.ETag(body)
	w.Header().Set("ETag", tag)
	conditions := r.Header.Values("If-None-Match")
	queryView := r.URL.Query().Get("history_view")
	unchangedView := page.Unchanged && (queryView == validators.HistoryView ||
		(queryView == "" && protocol.MatchesETag(conditions, validators.MetadataETag)))
	if unchangedView || protocol.MatchesETag(conditions, tag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(body)
}

func canonicalPageRequest(r *http.Request) (storage.TranscriptPageRequest, error) {
	query := r.URL.Query()
	limit := 200
	if query.Has("limit") {
		count, err := strconv.Atoi(query.Get("limit"))
		if err != nil || count < 1 || count > 1000 {
			return storage.TranscriptPageRequest{}, fmt.Errorf("limit must be between 1 and 1000")
		}
		limit = count
	}
	revision, err := nonNegative(query.Get("history_revision"), "history_revision")
	if err != nil {
		return storage.TranscriptPageRequest{}, err
	}
	if query.Has("after_seq") {
		if query.Has("before_seq") || query.Has("before_message_seq") || query.Has("before_event_seq") || query.Has("turns") {
			return storage.TranscriptPageRequest{}, fmt.Errorf("after_seq cannot be combined with backward pagination")
		}
		after, err := nonNegative(query.Get("after_seq"), "after_seq")
		if err != nil || strings.TrimSpace(query.Get("after_seq")) == "" {
			return storage.TranscriptPageRequest{}, fmt.Errorf("after_seq must be a non-negative integer")
		}
		if revision == 0 {
			return storage.TranscriptPageRequest{}, fmt.Errorf("history_revision is required with after_seq")
		}
		return storage.TranscriptPageRequest{Limit: limit, AfterSeq: &after, HistoryRevision: revision}, nil
	}
	before, err := nonNegative(query.Get("before_seq"), "before_seq")
	if err != nil || (query.Has("before_seq") && before == 0) {
		return storage.TranscriptPageRequest{}, fmt.Errorf("before_seq must be a positive integer")
	}
	return storage.TranscriptPageRequest{Limit: limit, BeforeSeq: before, HistoryRevision: revision}, nil
}

func stateResponse(job acp.Job) *acpStateResponse {
	return &acpStateResponse{
		ACPState: job.State, ACPAssistant: job.Assistant, ACPThought: job.Thought,
		ACPModes: job.Modes, ACPPlan: job.Plan, ACPToolCalls: job.ToolCalls,
		ACPPermissions: job.Permissions, ACPError: job.Error, ACPGoalRequested: job.GoalRequested,
		ACPActiveOperation: job.ActiveOperation, ACPLastEventAt: job.LastEventAt, ACPLastToolAt: job.LastToolAt,
	}
}

func pageRequest(r *http.Request) (storage.TranscriptPageRequest, error) {
	query := r.URL.Query()
	beforeMessageSeq, err := nonNegative(query.Get("before_message_seq"), "before_message_seq")
	if err != nil {
		return storage.TranscriptPageRequest{}, err
	}
	beforeEventSeq, err := nonNegative(query.Get("before_event_seq"), "before_event_seq")
	if err != nil {
		return storage.TranscriptPageRequest{}, err
	}
	turns := initialTurns
	if raw := strings.TrimSpace(query.Get("turns")); raw != "" {
		turns, err = strconv.Atoi(raw)
		if err != nil || turns <= 0 || turns > maxTurns {
			return storage.TranscriptPageRequest{}, fmt.Errorf("turns must be between 1 and %d", maxTurns)
		}
	}
	revision, err := nonNegative(query.Get("history_revision"), "history_revision")
	if err != nil {
		return storage.TranscriptPageRequest{}, err
	}
	if (beforeMessageSeq > 0 || beforeEventSeq > 0) && revision == 0 {
		return storage.TranscriptPageRequest{}, fmt.Errorf("history_revision is required with a history cursor")
	}
	return storage.TranscriptPageRequest{
		BeforeMessageSeq: beforeMessageSeq, BeforeEventSeq: beforeEventSeq,
		HistoryRevision: revision, Turns: turns,
	}, nil
}

func nonNegative(raw, name string) (int64, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, nil
	}
	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || value < 0 {
		return 0, fmt.Errorf("%s must be a non-negative integer", name)
	}
	return value, nil
}
