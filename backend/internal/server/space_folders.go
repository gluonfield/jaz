package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/wins/jaz/backend/internal/cloudsync"
	"github.com/wins/jaz/backend/internal/httpapi/cloud"
	"github.com/wins/jaz/backend/internal/storage"
)

const spaceFolderSettingsNamespace = "cloud_space_folders"

func (s *Server) handleSpaceFolders(w http.ResponseWriter, r *http.Request) {
	workspace := s.activeWorkspaceID()
	if expected := r.Header.Get(cloud.WorkspaceHeader); expected != "" && expected != workspace {
		cloud.WriteError(w, cloudsync.ErrWorkspaceChanged)
		return
	}
	if workspace == storage.LocalWorkspaceID {
		writeError(w, http.StatusBadRequest, fmt.Errorf("folder bindings require a Cloud workspace"))
		return
	}
	unlock := s.lockSession("space-folders:" + workspace)
	defer unlock()
	bindings := make(map[string]string)
	setting, err := s.Store.LoadSetting(spaceFolderSettingsNamespace, workspace)
	if err == nil {
		err = json.Unmarshal(setting.Value, &bindings)
	}
	if err != nil && !errors.Is(err, storage.ErrSettingNotFound) {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if r.Method == http.MethodPut {
		var req struct {
			SpaceID string `json:"space_id"`
			Path    string `json:"path"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		id := strings.TrimSpace(req.SpaceID)
		if id == "" {
			writeError(w, http.StatusBadRequest, fmt.Errorf("space_id is required"))
			return
		}
		if strings.TrimSpace(req.Path) == "" {
			delete(bindings, id)
		} else {
			folder, err := projectFromPath(req.Path)
			if err != nil {
				writeError(w, http.StatusBadRequest, err)
				return
			}
			bindings[id] = folder.Path
		}
		data, _ := json.Marshal(bindings)
		if _, err := s.Store.SaveSetting(spaceFolderSettingsNamespace, workspace, data); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
	}
	out := make(map[string]string, len(bindings))
	for id, path := range bindings {
		if folder, err := projectFromPath(path); err == nil {
			out[id] = folder.Path
		}
	}
	writeJSON(w, http.StatusOK, out)
}
