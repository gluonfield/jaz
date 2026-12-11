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
	Interrupt(context.Context, acp.SendRequest) (acp.Job, error)
}

type InputRuntime interface {
	Input(context.Context, acp.SteerRequest) (acp.Job, error)
	Interrupt(context.Context, acp.SendRequest) (acp.Job, error)
}

type InputRequest struct {
	Text            string
	Mode            string
	PlanRequested   bool
	ClientRequestID string
	Contexts        []storage.MessageContext
}

var errLiveFollowUpUnsupported = errors.New("This agent cannot accept live follow-ups while it is working.")

func ParseTurnMode(raw string) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(raw))
	switch mode {
	case "", "steer", "queue", "interrupt":
		return mode, nil
	default:
		return "", fmt.Errorf("mode must be steer, queue, or interrupt")
	}
}

func DecodeInput(w http.ResponseWriter, r *http.Request) (InputRequest, error) {
	var body struct {
		Message         string                   `json:"message"`
		Text            string                   `json:"text"`
		Mode            string                   `json:"mode"`
		PlanRequested   bool                     `json:"plan_requested"`
		ClientRequestID string                   `json:"client_request_id"`
		Contexts        []storage.MessageContext `json:"contexts,omitempty"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&body); err != nil {
		return InputRequest{}, err
	}
	text := cmp.Or(strings.TrimSpace(body.Message), strings.TrimSpace(body.Text))
	if !storage.HasMessageContent(text, body.Contexts, nil) {
		return InputRequest{}, fmt.Errorf("message is required")
	}
	mode, err := ParseTurnMode(body.Mode)
	if err != nil {
		return InputRequest{}, err
	}
	return InputRequest{
		Text:            text,
		Mode:            mode,
		PlanRequested:   body.PlanRequested,
		ClientRequestID: strings.TrimSpace(body.ClientRequestID),
		Contexts:        body.Contexts,
	}, nil
}

func DispatchInput(ctx context.Context, runtime InputRuntime, sessionID string, req InputRequest) error {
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
