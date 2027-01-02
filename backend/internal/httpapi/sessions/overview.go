package sessions

import (
	"errors"
	"net/http"
	"time"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionoverview"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type OverviewHandler struct {
	service *sessionoverview.Service
}

type overviewResponse struct {
	PluginViews []sessionevents.PluginView `json:"plugin_views"`
	AgentEvents []sessionevents.Event      `json:"agent_events,omitempty"`
	Threads     []overviewThreadResponse   `json:"threads"`
	Subagents   []overviewSubagentResponse `json:"subagents"`
}

type overviewThreadResponse struct {
	ID              string    `json:"id"`
	Slug            string    `json:"slug"`
	Title           string    `json:"title,omitempty"`
	Agent           string    `json:"acp_agent"`
	Model           string    `json:"model,omitempty"`
	ReasoningEffort string    `json:"reasoning_effort,omitempty"`
	State           string    `json:"state"`
	Archived        bool      `json:"archived,omitempty"`
	TurnStartedAt   time.Time `json:"turn_started_at,omitzero"`
	UpdatedAt       time.Time `json:"updated_at"`
	LastEventAt     time.Time `json:"last_event_at,omitzero"`
}

type overviewSubagentResponse struct {
	sessionevents.ProviderSubagentEvent
	Key       string    `json:"key"`
	Seq       int64     `json:"seq"`
	UpdatedAt time.Time `json:"updated_at"`
}

func NewOverviewHandler(service *sessionoverview.Service) *OverviewHandler {
	return &OverviewHandler{service: service}
}

func (h *OverviewHandler) ActiveChildren(activeWorkspace func() string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		titles, err := h.service.WorkingTitles(r.Context(), activeWorkspace(), r.PathValue("session"))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, err)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, titles)
	}
}

func (h *OverviewHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	view, err := h.service.Load(r.Context(), r.PathValue("session"))
	if err != nil {
		if errors.Is(err, storage.ErrSessionNotFound) {
			httpapi.WriteError(w, http.StatusNotFound, err)
			return
		}
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	response := overviewResponse{
		AgentEvents: view.AgentEvents, PluginViews: view.PluginViews,
		Threads:   make([]overviewThreadResponse, 0, len(view.Threads)),
		Subagents: make([]overviewSubagentResponse, 0, len(view.Subagents)),
	}
	for _, thread := range view.Threads {
		response.Threads = append(response.Threads, overviewThreadResponse{
			ID: thread.ID, Slug: thread.Slug, Title: thread.Title, Agent: thread.Agent,
			Model: thread.Model, ReasoningEffort: thread.ReasoningEffort,
			State: thread.State, Archived: thread.Archived, TurnStartedAt: thread.TurnStartedAt,
			UpdatedAt: thread.UpdatedAt, LastEventAt: thread.LastEventAt,
		})
	}
	for _, subagent := range view.Subagents {
		response.Subagents = append(response.Subagents, overviewSubagentResponse{
			ProviderSubagentEvent: subagent.ProviderSubagentEvent,
			Key:                   subagent.Key, Seq: subagent.Seq, UpdatedAt: subagent.UpdatedAt,
		})
	}
	httpapi.WriteJSON(w, http.StatusOK, response)
}
