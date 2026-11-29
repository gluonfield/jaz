package voice

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/wins/jaz/backend/internal/httpapi"
	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
	"github.com/wins/jaz/backend/internal/voice/live"
)

type Handler struct {
	service    *live.Service
	transcript *live.Transcript
}

func NewHandler(service *live.Service, transcript *live.Transcript) *Handler {
	return &Handler{service: service, transcript: transcript}
}

func (h *Handler) Settings(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	var status live.Status
	var err error
	if r.Method == http.MethodPut {
		var input live.Settings
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&input); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err)
			return
		}
		status, err = h.service.SaveSettings(input)
	} else {
		status, err = h.service.Settings()
		w.Header().Set("Server-Timing", fmt.Sprintf("voice_settings;dur=%.3f", time.Since(started).Seconds()*1000))
	}
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, status)
}

func (h *Handler) Connect(w http.ResponseWriter, r *http.Request) {
	var input struct {
		SDP       string `json:"sdp"`
		Context   string `json:"context"`
		SessionID string `json:"session_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024)).Decode(&input); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	started := time.Now()
	connection, err := h.service.Connect(r.Context(), input.SDP, input.Context, input.SessionID)
	timing := connection.Timing
	w.Header().Set("Server-Timing", fmt.Sprintf("voice_context;dur=%.3f, voice_auth;dur=%.3f, voice_upstream;dur=%.3f, voice_connect;dur=%.3f",
		timing.Context.Seconds()*1000, timing.Auth.Seconds()*1000, timing.Upstream.Seconds()*1000, time.Since(started).Seconds()*1000))
	if err != nil {
		writeError(w, err)
		return
	}
	if connection.Provider != "" {
		w.Header().Set("X-Jaz-Voice-Provider", connection.Provider)
	}
	if connection.Voice != "" {
		w.Header().Set("X-Jaz-Voice-Name", connection.Voice)
	}
	httpapi.WriteJSON(w, http.StatusCreated, connection)
}

func (h *Handler) Prewarm(w http.ResponseWriter, r *http.Request) {
	settings, err := h.service.Prewarm(r.Context())
	if settings.Provider != "" {
		w.Header().Set("X-Jaz-Voice-Provider", settings.Provider)
	}
	if settings.Voice != "" {
		w.Header().Set("X-Jaz-Voice-Name", settings.Voice)
	}
	if err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) Transcript(w http.ResponseWriter, r *http.Request) {
	var messages []sessionevents.VoiceMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&messages); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	if err := h.transcript.Append(r.PathValue("session"), messages); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) Diagnostics(w http.ResponseWriter, r *http.Request) {
	var records []live.Diagnostic
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&records); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	if err := h.transcript.Record(r.PathValue("session"), records); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeError(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	if errors.Is(err, storage.ErrSessionNotFound) {
		status = http.StatusNotFound
	} else if errors.Is(err, live.ErrInput) {
		status = http.StatusBadRequest
	} else if errors.Is(err, live.ErrUnavailable) {
		status = http.StatusServiceUnavailable
	}
	httpapi.WriteError(w, status, err)
}
