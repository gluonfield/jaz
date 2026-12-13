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
	"github.com/gluonfield/jaz/protocol"
)

type Runtime interface {
	SetSessionConfig(context.Context, string, string, string) error
	SetDeferredMCPTools(context.Context, string, bool) error
	StopBackgroundTask(context.Context, string, string) error
	Input(context.Context, acp.SteerRequest) (acp.Job, error)
	Interrupt(context.Context, acp.SendRequest) (acp.Job, error)
}

type InputRuntime interface {
	Input(context.Context, acp.SteerRequest) (acp.Job, error)
	Interrupt(context.Context, acp.SendRequest) (acp.Job, error)
}

var errLiveFollowUpUnsupported = errors.New("This agent cannot accept live follow-ups while it is working.")

func DecodeInput(w http.ResponseWriter, r *http.Request) (protocol.SteerTurn, error) {
	var body protocol.AgentInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&body); err != nil {
		return protocol.SteerTurn{}, err
	}
	body.Text = cmp.Or(strings.TrimSpace(body.Message), body.Text)
	err := body.Normalize()
	return body.SteerTurn, err
}

func DispatchInput(ctx context.Context, runtime InputRuntime, sessionID string, req protocol.SteerTurn) error {
	if runtime == nil {
		return acp.ErrSteeringUnsupported
	}
	input := acp.SteerRequest{
		Session:         sessionID,
		Message:         req.Text,
		Contexts:        req.Contexts,
		ClientRequestID: req.ClientRequestID,
		PlanRequested:   req.PlanRequested,
		FromUser:        true,
	}
	if req.Mode == "interrupt" {
		_, err := runtime.Interrupt(ctx, input)
		return err
	}
	_, err := runtime.Input(ctx, input)
	return err
}

func WriteInputError(w http.ResponseWriter, err error) {
	status := http.StatusConflict
	if errors.Is(err, acp.ErrSteeringUnsupported) {
		status = http.StatusNotImplemented
		err = errLiveFollowUpUnsupported
	}
	httpapi.WriteError(w, status, err)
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
	req, err := DecodeInput(w, r)
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	if req.Mode == "queue" {
		httpapi.WriteError(w, http.StatusNotImplemented, errors.New("queueing requires the canonical /v1/threads/{id}/agent/input route"))
		return
	}
	if err := DispatchInput(r.Context(), h.runtime, r.PathValue("session"), req); err != nil {
		WriteInputError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, struct{}{})
}
