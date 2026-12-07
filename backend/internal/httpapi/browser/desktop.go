package browser

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/browsercontrol"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/settings"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type DesktopHandler struct {
	Backend *browsercontrol.DesktopBackend
	Store   interface {
		storage.SettingsStorage
		LoadSession(string) (storage.Session, error)
	}
}

func (h DesktopHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	config, err := settings.LoadBrowserSettings(h.Store)
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	if !config.Enabled {
		http.Error(w, "enable browser tools in Browser settings", http.StatusForbidden)
		return
	}
	var session storage.Session
	if id := r.PathValue("session"); id != "" {
		session, err = h.Store.LoadSession(id)
		if err != nil {
			status := http.StatusInternalServerError
			if errors.Is(err, storage.ErrSessionNotFound) {
				status = http.StatusNotFound
			}
			httpapi.WriteError(w, status, err)
			return
		}
	}
	if r.Method == http.MethodPost {
		var input browsercontrol.ActionInput
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 150000)).Decode(&input); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err)
			return
		}
		if input.Action == browsercontrol.ActionScript {
			http.Error(w, "nested browser scripts are unsupported", http.StatusBadRequest)
			return
		}
		input, err = browsercontrol.NormalizeActionInput(input)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err)
			return
		}
		input.Session = session.ID
		out, err := h.Backend.Call(r.Context(), input)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, out)
		return
	}
	conn, err := httpapi.UpgradeWebSocket(w, r)
	if err != nil {
		return
	}
	stop := context.AfterFunc(r.Context(), func() {
		_ = conn.Close()
	})
	defer stop()
	if session.ID == "" {
		h.Backend.ConnectHost(r.Context(), conn)
	} else {
		h.Backend.Connect(r.Context(), session.ID, conn)
	}
}
