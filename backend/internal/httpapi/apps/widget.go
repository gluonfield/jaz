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
	action, status := appbundle.ParseWidgetAction(r)
	if status != 0 {
		if status == http.StatusMethodNotAllowed {
			w.Header().Set("Allow", "GET, POST")
		}
		w.WriteHeader(status)
		return
	}
	snap, err := h.service.Widget(r.Context(), r.Header.Get("X-Jaz-Widget-Ticket"), action)
	if err != nil {
		writeAppError(w, err)
		return
	}
	w.Header().Set("ETag", appbundle.RevisionETag(snap.Revision))
	httpapi.WriteJSON(w, http.StatusOK, snap)
}
