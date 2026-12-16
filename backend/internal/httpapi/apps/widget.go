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
	ticket, action, ok := appbundle.ReadWidgetRequest(w, r)
	if !ok {
		return
	}
	snap, err := h.service.Widget(r.Context(), ticket, action)
	if err != nil {
		writeAppError(w, err)
		return
	}
	w.Header().Set("ETag", appbundle.RevisionETag(snap.Revision))
	httpapi.WriteJSON(w, http.StatusOK, snap)
}
