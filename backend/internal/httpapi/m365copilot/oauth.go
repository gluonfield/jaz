package m365copilot

import (
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	core "github.com/gluonfield/jaz/backend/internal/m365copilot"
	"github.com/gluonfield/jaz/protocol/oauthcallback"
)

type Handler struct {
	auth *core.AuthService
}

func NewHandler(auth *core.AuthService) *Handler {
	return &Handler{auth: auth}
}

func CallbackURL(r *http.Request, publicBaseURL string) string {
	base := strings.TrimRight(strings.TrimSpace(publicBaseURL), "/")
	if base == "" {
		base = httpapi.RequestBaseURL(r)
	}
	if base == "" {
		return ""
	}
	return base + core.OAuthCallbackPath
}

func (h *Handler) Callback(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if err := h.auth.CompleteCallback(r.Context(), q.Get("state"), q.Get("code"), q.Get("error"), q.Get("error_description")); err != nil {
		oauthcallback.Failed(w, http.StatusBadRequest, err.Error())
		return
	}
	oauthcallback.Connected(w)
}
