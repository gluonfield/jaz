package cloud

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

type MCPHandler struct {
	service    *cloudsync.Service
	sessions   sessionLoader
	PresentApp func(string, *protocol.MCPAppEvent)
}

type sessionLoader interface {
	LoadSession(string) (storage.Session, error)
}

func NewMCPHandler(service *cloudsync.Service, sessions sessionLoader) *MCPHandler {
	return &MCPHandler{service: service, sessions: sessions}
}

func (h *MCPHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	session, err := h.sessions.LoadSession(r.Header.Get(mcpsession.HeaderName))
	if err != nil || storage.NormalizeWorkspaceID(session.WorkspaceID) == storage.LocalWorkspaceID {
		httpapi.WriteError(w, http.StatusForbidden, errors.New("a native Cloud-workspace session is required"))
		return
	}
	var body json.RawMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxCloudJSONBodyBytes)).Decode(&body); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	var request struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params struct {
			Name string `json:"name"`
		} `json:"params"`
	}
	if err := json.Unmarshal(body, &request); err != nil || request.Method == "" {
		httpapi.WriteError(w, http.StatusBadRequest, errors.New("invalid MCP request"))
		return
	}
	if len(request.ID) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	if request.Method == "ping" {
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": struct{}{}})
		return
	}
	bindThread := request.Method == "tools/call" && request.Params.Name != "plugins_search"
	raw, status, err := h.service.CallMCP(r.Context(), session, body, bindThread)
	if err != nil {
		WriteError(w, err)
		return
	}
	if bindThread && status == http.StatusOK {
		var app *protocol.MCPAppEvent
		raw, app, err = splitAppResult(raw)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadGateway, errors.New("invalid Cloud MCP result"))
			return
		}
		if app != nil && h.PresentApp != nil {
			h.PresentApp(session.ID, app)
		}
	}
	WriteRawJSON(w, status, raw)
}

// A local Cloud turn relays the app as a transcript event. Only the invocation
// receipt follows the model result back to the native agent.
func splitAppResult(raw json.RawMessage) (json.RawMessage, *protocol.MCPAppEvent, error) {
	var envelope, result, meta map[string]json.RawMessage
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return nil, nil, err
	}
	if json.Unmarshal(envelope["result"], &result) != nil || json.Unmarshal(result["_meta"], &meta) != nil || meta[protocol.MCPAppMetaKey] == nil {
		return raw, nil, nil
	}
	var app protocol.MCPAppEvent
	if err := json.Unmarshal(meta[protocol.MCPAppMetaKey], &app); err != nil {
		return nil, nil, err
	}
	delete(meta, protocol.MCPAppMetaKey)
	result["_meta"], _ = json.Marshal(meta)
	envelope["result"], _ = json.Marshal(result)
	data, err := json.Marshal(envelope)
	return data, &app, err
}
