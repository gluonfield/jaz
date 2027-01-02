package settings

import (
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/prompt"
)

type ResponseHandler struct {
	Store storage.SettingsStorage
}

func (h ResponseHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var settings prompt.ResponseSettings
	var err error
	if r.Method == http.MethodPut {
		settings, err = prompt.DecodeResponseSettings(http.MaxBytesReader(w, r.Body, 4096))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err)
			return
		}
		err = storage.SaveResponseSettings(h.Store, settings)
	} else {
		settings, err = storage.LoadResponseSettings(h.Store)
	}
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, settings)
}
