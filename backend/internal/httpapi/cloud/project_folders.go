package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/wins/jaz/backend/internal/machinebridge"
	"github.com/wins/jaz/backend/internal/projects"
	"github.com/wins/jaz/backend/internal/storage"
)

var errNoDevice = errors.New("connect this computer to Jaz Cloud to add its folders")

// patchFolders completes the local folders a raw Cloud project patch sets.
func (h *Handler) patchFolders(ctx context.Context, body json.RawMessage) (json.RawMessage, error) {
	var patch map[string]json.RawMessage
	if err := json.Unmarshal(body, &patch); err != nil {
		return nil, err
	}
	raw, ok := patch["local_folders"]
	if !ok || string(raw) == "null" {
		return body, nil
	}
	var folders []storage.ProjectLocalFolder
	if err := json.Unmarshal(raw, &folders); err != nil {
		return nil, err
	}
	folders, err := h.shareFolders(ctx, folders)
	if err != nil {
		return nil, err
	}
	if patch["local_folders"], err = json.Marshal(folders); err != nil {
		return nil, err
	}
	return json.Marshal(patch)
}

// shareFolders completes a Cloud project's folders on this device and grants
// the owner's Cloud chats access to them through this device's bridge.
// Folders on the owner's other devices pass through to Cloud unchanged.
func (h *Handler) shareFolders(ctx context.Context, folders []storage.ProjectLocalFolder) ([]storage.ProjectLocalFolder, error) {
	if h.machineBridge == nil {
		if slices.ContainsFunc(folders, func(f storage.ProjectLocalFolder) bool { return f.DeviceID == "" }) {
			return nil, errNoDevice
		}
		return folders, nil
	}
	status := h.machineBridge.Status()
	folders, err := projects.NormalizeFolders(ctx, status.DeviceID, folders)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, f := range folders {
		if f.DeviceID == status.DeviceID {
			paths = append(paths, f.Path)
		}
	}
	if cfg, changed := machinebridge.ShareFolders(status.Config, paths); changed {
		_, err = h.machineBridge.UpdateConfig(ctx, cfg)
	}
	return folders, err
}
