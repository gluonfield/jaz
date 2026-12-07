package agentsessions

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type Runtime interface {
	SetSessionConfig(context.Context, string, string, string) error
	SetDeferredMCPTools(context.Context, string, bool) error
	StopBackgroundTask(context.Context, string, string) error
	Input(context.Context, acp.SteerRequest) (acp.Job, error)
}

type interrupter interface {
	Interrupt(context.Context, acp.SendRequest) (acp.Job, error)
}

type Handler struct{ runtime Runtime }

func NewHandler(runtime Runtime) *Handler {
	return &Handler{runtime: runtime}
}

func (h *Handler) SetMCPDiscovery(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Deferred *bool `json:"deferred"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&input); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	if input.Deferred == nil {
		httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("deferred is required"))
		return
	}
	if err := h.runtime.SetDeferredMCPTools(r.Context(), r.PathValue("session"), *input.Deferred); err != nil {
		httpapi.WriteError(w, http.StatusConflict, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, struct{}{})
}

func (h *Handler) SetConfig(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ID    string  `json:"id"`
		Value *string `json:"value"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&input); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	input.ID = strings.TrimSpace(input.ID)
	if input.ID == "" || input.Value == nil {
		httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("config id and value are required"))
		return
	}
	if err := h.runtime.SetSessionConfig(r.Context(), r.PathValue("session"), input.ID, *input.Value); err != nil {
		httpapi.WriteError(w, http.StatusConflict, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, struct{}{})
}

func (h *Handler) StopTask(w http.ResponseWriter, r *http.Request) {
	if err := h.runtime.StopBackgroundTask(r.Context(), r.PathValue("session"), r.PathValue("task")); err != nil {
		httpapi.WriteError(w, http.StatusConflict, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, struct{}{})
}

func (h *Handler) Input(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Message       string                   `json:"message"`
		Text          string                   `json:"text"`
		Mode          string                   `json:"mode"`
		PlanRequested bool                     `json:"plan_requested"`
		Contexts      []storage.MessageContext `json:"contexts,omitempty"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&input); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	text := cmp.Or(strings.TrimSpace(input.Message), strings.TrimSpace(input.Text))
	if text == "" {
		httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("message is required"))
		return
	}
	mode := strings.ToLower(strings.TrimSpace(input.Mode))
	switch mode {
	case "", "steer", "queue", "interrupt":
	default:
		httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("mode must be steer, queue, or interrupt"))
		return
	}
	req := acp.SteerRequest{
		Session:       r.PathValue("session"),
		Message:       text,
		Contexts:      input.Contexts,
		PlanRequested: input.PlanRequested,
		FromUser:      true,
	}
	var err error
	switch mode {
	case "interrupt":
		run, ok := h.runtime.(interrupter)
		if !ok {
			httpapi.WriteError(w, http.StatusNotImplemented, errors.New("interrupt is not supported by this runtime"))
			return
		}
		_, err = run.Interrupt(r.Context(), req)
	case "queue":
		httpapi.WriteError(w, http.StatusNotImplemented, errors.New("queueing requires the canonical /v1/threads/{id}/agent/input route"))
		return
	default:
		_, err = h.runtime.Input(r.Context(), req)
	}
	if err != nil {
		status := http.StatusConflict
		if errors.Is(err, acp.ErrSteeringUnsupported) {
			status = http.StatusNotImplemented
			err = errors.New("This agent cannot accept live follow-ups while it is working.")
		}
		httpapi.WriteError(w, status, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, struct{}{})
}
