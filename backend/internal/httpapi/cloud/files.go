package cloud

import (
	"errors"
	"mime"
	"net/http"
	"net/url"
	"path"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
)

func (h *Handler) ProxyRunFile(w http.ResponseWriter, r *http.Request) {
	resp, err := h.service.OpenRunFile(r)
	if err == nil && resp.StatusCode >= http.StatusOK && resp.StatusCode < http.StatusMultipleChoices && r.URL.Query().Get("download") == "1" {
		name := path.Base(r.PathValue("path"))
		resp.Header.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	}
	writeFile(w, resp, err)
}

func (h *ProjectsHandler) ProxyFileContent(w http.ResponseWriter, r *http.Request) {
	resp, err := h.service.OpenProjectFile(r)
	writeFile(w, resp, err)
}

func writeFile(w http.ResponseWriter, resp *http.Response, err error) {
	if err != nil {
		var requestError *url.Error
		if errors.As(err, &requestError) {
			err = requestError.Err
		}
		WriteError(w, err)
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	cloudsync.WriteProxyResponse(w, resp)
}
