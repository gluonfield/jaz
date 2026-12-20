package storageusage

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"sync"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/worktrees"
)

func New(root string, pruner worktrees.Pruner) http.HandlerFunc {
	var mu sync.Mutex
	var last map[string]worktrees.Item
	return func(w http.ResponseWriter, r *http.Request) {
		if !httpapi.TrustedLocalRequest(r) {
			httpapi.WriteError(w, http.StatusForbidden, errors.New("storage review requires a local connection"))
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			view, err := pruner.Inspect(r.Context(), root)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, err)
				return
			}
			selections := make(map[string]worktrees.Item)
			for _, item := range view.Items {
				if item.Token != "" {
					selections[item.Token] = item
				}
			}
			mu.Lock()
			last = selections
			mu.Unlock()
			httpapi.WriteJSON(w, http.StatusOK, view)
			return
		}
		var body struct {
			Token string `json:"token"`
		}
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
		dec.DisallowUnknownFields()
		if media != "application/json" || dec.Decode(&body) != nil || dec.Decode(new(any)) != io.EOF || body.Token == "" {
			httpapi.WriteError(w, http.StatusBadRequest, errors.New("select a directory to reclaim"))
			return
		}
		mu.Lock()
		item, ok := last[body.Token]
		delete(last, body.Token)
		mu.Unlock()
		if !ok {
			httpapi.WriteError(w, http.StatusConflict, worktrees.ErrChanged)
			return
		}
		if err := pruner.Reclaim(r.Context(), item); err != nil {
			httpapi.WriteError(w, http.StatusConflict, err)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, struct{}{})
	}
}
