package bots

import (
	"encoding/json"
	"errors"
	"net/http"

	botcore "github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type CloudProxy interface {
	ProxyActiveWorkspace(http.ResponseWriter, *http.Request) bool
	ProxyActiveWorkspaceSSE(http.ResponseWriter, *http.Request) bool
}

type Handler struct {
	bots   *botcore.Service
	events *sessionevents.Bus
	cloud  CloudProxy
}

func NewHandler(bots *botcore.Service, events *sessionevents.Bus) *Handler {
	return &Handler{bots: bots, events: events}
}

func (h *Handler) WithCloud(cloud CloudProxy) *Handler {
	h.cloud = cloud
	return h
}

func (h *Handler) proxyCloud(w http.ResponseWriter, r *http.Request) bool {
	return h.cloud != nil && h.cloud.ProxyActiveWorkspace(w, r)
}

func (h *Handler) proxyCloudSSE(w http.ResponseWriter, r *http.Request) bool {
	return h.cloud != nil && h.cloud.ProxyActiveWorkspaceSSE(w, r)
}

type listResponse struct {
	Bots []botcore.Bot `json:"bots"`
}

type groupRequest struct {
	Name    string   `json:"name"`
	Members []string `json:"members"`
}

type pinsRequest struct {
	IDs []string `json:"ids"`
}

type messageRequest struct {
	Text          string   `json:"text"`
	AttachmentIDs []string `json:"attachment_ids"`
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	bots, err := h.bots.ListWithPrimary(r.Context())
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, listResponse{Bots: bots})
}

func (h *Handler) Primary(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	bot, err := h.bots.Primary(r.Context())
	writeBot(w, bot, err)
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	bot, err := h.bots.LoadForActiveWorkspace(r.PathValue("bot"))
	writeBot(w, bot, err)
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	var input botcore.CreateBot
	if !decode(w, r, &input) {
		return
	}
	bot, err := h.bots.Create(r.Context(), input)
	writeBot(w, bot, err)
}

func (h *Handler) CreateGroup(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	var input groupRequest
	if !decode(w, r, &input) {
		return
	}
	bot, err := h.bots.CreateGroup(input.Name, input.Members)
	writeBot(w, bot, err)
}

func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	var input botcore.UpdateBot
	if !decode(w, r, &input) {
		return
	}
	id := r.PathValue("bot")
	if _, err := h.bots.LoadForActiveWorkspace(id); err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	bot, err := h.bots.Update(r.Context(), id, input)
	writeBot(w, bot, err)
}

func (h *Handler) Pin(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	var input pinsRequest
	if !decode(w, r, &input) {
		return
	}
	if err := h.bots.Pin(input.IDs); err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	id := r.PathValue("bot")
	if _, err := h.bots.LoadForActiveWorkspace(id); err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	if err := h.bots.Delete(id); err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) Post(w http.ResponseWriter, r *http.Request) {
	if h.proxyCloud(w, r) {
		return
	}
	var input messageRequest
	if !decode(w, r, &input) {
		return
	}
	id := r.PathValue("bot")
	if _, err := h.bots.LoadForActiveWorkspace(id); err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	if err := h.bots.Post(id, input.Text, input.AttachmentIDs); err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func decode(w http.ResponseWriter, r *http.Request, target any) bool {
	if err := json.NewDecoder(r.Body).Decode(target); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return false
	}
	return true
}

func writeBot(w http.ResponseWriter, bot botcore.Bot, err error) {
	if err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, bot)
}

func errorStatus(err error) int {
	if errors.Is(err, storage.ErrMainBot) {
		return http.StatusConflict
	}
	if errors.Is(err, storage.ErrBotNotFound) {
		return http.StatusNotFound
	}
	return http.StatusBadRequest
}
