package sessions

import (
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

type sessionListStore interface {
	ListSessions(storage.SessionFilter) ([]storage.Session, error)
}

type ListHandler struct {
	store     sessionListStore
	workspace func() string
}

type listResponse struct {
	Threads    []sessionview.Response `json:"threads"`
	NextCursor string                 `json:"next_cursor,omitempty"`
}

func NewListHandler(store sessionListStore) *ListHandler {
	return &ListHandler{store: store}
}

func (h *ListHandler) WithWorkspace(workspace func() string) *ListHandler {
	h.workspace = workspace
	return h
}

func (h *ListHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	page, err := protocol.ParseThreadFilter(r.URL.Query())
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	if page.SpaceID != "" || h.workspace != nil && h.workspace() != storage.LocalWorkspaceID {
		httpapi.WriteJSON(w, http.StatusOK, listResponse{Threads: []sessionview.Response{}})
		return
	}
	limit := page.Limit
	filter := storage.SessionFilter{
		Query:           page.Query,
		WorkspaceID:     storage.LocalWorkspaceID,
		ParentID:        page.ParentID,
		ParentOnly:      page.ParentOnly,
		RootOnly:        page.RootOnly,
		Runtime:         page.Runtime,
		IncludeChildren: page.IncludeChildren,
		SourceType:      page.SourceType,
		SourceID:        page.SourceID,
		IncludeSourced:  page.IncludeSourced,
		Archived:        page.Archived,
		UpdatedSince:    page.UpdatedSince,
	}
	if page.AfterID != "" {
		filter.After = &storage.SessionPosition{AttentionAt: page.After, ID: page.AfterID}
	}
	if limit > 0 {
		filter.Limit = limit + 1
	}
	sessions, err := h.store.ListSessions(filter)
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	var nextCursor string
	if limit > 0 && len(sessions) > limit {
		sessions = sessions[:limit]
		last := sessions[len(sessions)-1]
		nextCursor = protocol.ThreadCursor(storage.SessionAttentionAt(last), last.ID)
	}
	httpapi.WriteJSON(w, http.StatusOK, listResponse{Threads: sessionview.Responses(sessions), NextCursor: nextCursor})
}
