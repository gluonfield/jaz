package cloud

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func UpdateThreadUserState(w http.ResponseWriter, r *http.Request, workspace string, update func(context.Context, string, string, storage.CloudThreadUserStatePatch) (storage.Session, json.RawMessage, error)) {
	var body storage.ThreadUserStatePatch
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxCloudJSONBodyBytes)).Decode(&body); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	_, raw, err := update(r.Context(), workspace, r.PathValue("id"), body)
	if err != nil {
		WriteError(w, err)
		return
	}
	WriteRawJSON(w, http.StatusOK, raw)
}
