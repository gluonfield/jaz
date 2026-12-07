package projects

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// instruction matches a Jaz Cloud instruction record.
type instruction struct {
	Scope     string    `json:"scope"`
	ScopeID   string    `json:"scope_id"`
	Kind      string    `json:"kind"`
	BodyMD    string    `json:"body_md"`
	Version   string    `json:"version"`
	UpdatedAt time.Time `json:"updated_at,omitzero"`
}

// page matches a Jaz Cloud memory page.
type page struct {
	Slug      string    `json:"slug"`
	BodyMD    string    `json:"body_md"`
	Version   string    `json:"version"`
	UpdatedAt time.Time `json:"updated_at,omitzero"`
}

const shortTermSlug = "SHORT_TERM"

// GetInstruction and PutInstruction serve a Local project's AGENTS.md.
func (h *Handler) GetInstruction(w http.ResponseWriter, r *http.Request) {
	key, ok := instructionKey(w, r)
	if !ok {
		return
	}
	doc, err := h.instructions.Get(localContext(r), key)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, instructionFrom(doc))
}

func (h *Handler) PutInstruction(w http.ResponseWriter, r *http.Request) {
	key, ok := instructionKey(w, r)
	if !ok {
		return
	}
	var body struct {
		BodyMD          string `json:"body_md"`
		ExpectedVersion string `json:"expected_version"`
	}
	if !decode(w, r, &body) {
		return
	}
	doc, err := h.instructions.Save(localContext(r), key, body.BodyMD, body.ExpectedVersion)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, instructionFrom(doc))
}

// GetMemory and PutMemory serve a Local project's SHORT_TERM memory page.
func (h *Handler) GetMemory(w http.ResponseWriter, r *http.Request) {
	key, ok := memoryKey(w, r)
	if !ok {
		return
	}
	doc, err := h.instructions.Get(localContext(r), key)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page{Slug: shortTermSlug, BodyMD: doc.Content, Version: doc.Version, UpdatedAt: doc.UpdatedAt})
}

func (h *Handler) PutMemory(w http.ResponseWriter, r *http.Request) {
	key, ok := memoryKey(w, r)
	if !ok {
		return
	}
	var body struct {
		Content         string `json:"content"`
		ExpectedVersion string `json:"expected_version"`
	}
	if !decode(w, r, &body) {
		return
	}
	doc, err := h.instructions.Save(localContext(r), key, body.Content, body.ExpectedVersion)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page{Slug: shortTermSlug, BodyMD: doc.Content, Version: doc.Version, UpdatedAt: doc.UpdatedAt})
}

func instructionKey(w http.ResponseWriter, r *http.Request) (instructions.Key, bool) {
	key := instructions.Key{Scope: instructions.Scope(r.PathValue("scope")), ScopeID: r.PathValue("scope_id"), Kind: instructions.Kind(r.PathValue("kind"))}
	if key.Scope != instructions.ScopeSpace || key.Kind != instructions.KindAgents || !projects.ValidID(key.ScopeID) {
		httpapi.WriteError(w, http.StatusNotFound, errors.New("Local workspaces keep only project instructions here"))
		return instructions.Key{}, false
	}
	return key, true
}

func memoryKey(w http.ResponseWriter, r *http.Request) (instructions.Key, bool) {
	q := r.URL.Query()
	id := q.Get("scope_id")
	if r.PathValue("path") != shortTermSlug || q.Get("scope") != string(instructions.ScopeSpace) || !projects.ValidID(id) {
		httpapi.WriteError(w, http.StatusNotFound, errors.New("Local workspaces keep only project memory here"))
		return instructions.Key{}, false
	}
	return instructions.Key{Scope: instructions.ScopeSpace, ScopeID: id, Kind: instructions.KindShortTerm}, true
}

// localContext keeps a request on Local documents even if the active
// workspace changes while it runs.
func localContext(r *http.Request) context.Context {
	return sessioncontext.WithWorkspaceID(r.Context(), storage.LocalWorkspaceID)
}

func instructionFrom(doc instructions.Document) instruction {
	return instruction{
		Scope:     string(doc.Key.Scope),
		ScopeID:   doc.Key.ScopeID,
		Kind:      string(doc.Key.Kind),
		BodyMD:    doc.Content,
		Version:   doc.Version,
		UpdatedAt: doc.UpdatedAt,
	}
}
