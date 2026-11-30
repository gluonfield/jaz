package agentsessions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/wins/jaz/backend/internal/acp"
	"github.com/wins/jaz/backend/internal/httpapi"
	"github.com/wins/jaz/backend/internal/storage"
)

type Runtime interface {
	SetSessionConfig(context.Context, string, string, string) error
	SetDeferredMCPTools(context.Context, string, bool) error
	StopBackgroundTask(context.Context, string, string) error
	Input(context.Context, acp.SteerRequest) (acp.Job, error)
}

type CloudProxy interface {
	ProxyActiveWorkspace(http.ResponseWriter, *http.Request) bool
}

type Handler struct {
	runtime Runtime
	cloud   CloudProxy
}

func NewHandler(runtime Runtime) *Handler {
	return &Handler{runtime: runtime}
}

func (h *Handler) WithCloud(cloud CloudProxy) *Handler {
	h.cloud = cloud
	return h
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
	if h.cloud != nil && h.cloud.ProxyActiveWorkspace(w, r) {
		return
	}
	var input struct {
		Message  string                   `json:"message"`
		Contexts []storage.MessageContext `json:"contexts,omitempty"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&input); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	input.Message = strings.TrimSpace(input.Message)
	if input.Message == "" {
		httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("message is required"))
		return
	}
	sessionID := r.PathValue("session")
	if sessionID == "" {
		sessionID = r.PathValue("id")
	}
	_, err := h.runtime.Input(r.Context(), acp.SteerRequest{Session: sessionID, Message: input.Message, Contexts: input.Contexts, FromUser: true})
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
