package swarm

import (
	"bytes"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/swarm"
)

type Handler struct {
	service *swarm.Service
}

func NewHandler(service *swarm.Service) *Handler {
	return &Handler{service: service}
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request, thread storage.Session) {
	var before int64
	if raw := r.URL.Query().Get("before_seq"); raw != "" {
		var err error
		before, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || before <= 0 {
			httpapi.WriteError(w, http.StatusBadRequest, errors.New("before_seq must be a positive integer"))
			return
		}
	}
	overview, err := h.service.Overview(r.Context(), thread.ID, before)
	if errors.Is(err, storage.ErrSwarmNotFound) {
		httpapi.WriteError(w, http.StatusNotFound, err)
		return
	}
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, errors.New("could not load swarm"))
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	httpapi.WriteJSON(w, http.StatusOK, overview)
}

func (h *Handler) Screenshot(w http.ResponseWriter, r *http.Request, thread storage.Session) {
	seq, seqErr := strconv.ParseInt(r.PathValue("seq"), 10, 64)
	index, indexErr := strconv.ParseInt(r.PathValue("index"), 10, 64)
	if seqErr != nil || indexErr != nil || seq <= 0 || index < 0 {
		http.NotFound(w, r)
		return
	}
	image, err := h.service.Screenshot(r.Context(), thread.ID, seq, index)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", image.ContentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeContent(w, r, fmt.Sprintf("screenshot-%d-%d", seq, index), time.Time{}, bytes.NewReader(image.Data))
}
