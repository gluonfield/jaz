package apps

import (
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/protocol/appbundle"
)

func (h *Handler) IssueWidget(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	grant, err := h.service.IssueWidget(r.Context(), r.PathValue("id"))
	if err != nil {
		writeAppError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, grant)
}

func (h *Handler) ServeWidget(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	var revision *int64
	switch r.Method {
	case http.MethodGet:
	case http.MethodPost:
		var err error
		revision, err = appbundle.ExpectedRevision(r.Header.Get("If-Match"), "", nil)
		if err != nil || revision == nil {
			w.WriteHeader(http.StatusPreconditionRequired)
			return
		}
	default:
		w.Header().Set("Allow", "GET, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	snap, err := h.service.Widget(r.Context(), r.Header.Get("X-Jaz-Widget-Ticket"), revision)
	if err != nil {
		writeAppError(w, err)
		return
	}
	w.Header().Set("ETag", appbundle.RevisionETag(snap.Revision))
	httpapi.WriteJSON(w, http.StatusOK, snap)
}
