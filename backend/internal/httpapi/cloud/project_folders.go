package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

var errNoDevice = errors.New("connect this computer to Jaz Cloud to add its folders")

// completeFolders completes a Cloud project's folders on this computer before
// Cloud stores them. Folders on the owner's other computers pass through.
func (h *ProjectsHandler) completeFolders(ctx context.Context, folders []storage.ProjectLocalFolder) ([]storage.ProjectLocalFolder, error) {
	if h.bridge != nil {
		return projects.NormalizeFolders(ctx, h.bridge.Status().DeviceID, folders)
	}
	if slices.ContainsFunc(folders, func(f storage.ProjectLocalFolder) bool { return f.DeviceID == "" }) {
		return nil, errNoDevice
	}
	return folders, nil
}

// completePatch completes the folders a raw Cloud project patch sets, and
// reports whether it sets them.
func (h *ProjectsHandler) completePatch(ctx context.Context, body json.RawMessage) (json.RawMessage, bool, error) {
	var patch map[string]json.RawMessage
	if err := json.Unmarshal(body, &patch); err != nil {
		return nil, false, err
	}
	raw, ok := patch["local_folders"]
	if !ok || string(raw) == "null" {
		return body, false, nil
	}
	var folders []storage.ProjectLocalFolder
	if err := json.Unmarshal(raw, &folders); err != nil {
		return nil, false, err
	}
	folders, err := h.completeFolders(ctx, folders)
	if err != nil {
		return nil, false, err
	}
	if patch["local_folders"], err = json.Marshal(folders); err != nil {
		return nil, false, err
	}
	body, err = json.Marshal(patch)
	return body, true, err
}

// shareFolders brings the grants that let a Cloud project's chats into its
// folders on this computer in line with the folders Cloud stored for it.
func (h *ProjectsHandler) shareFolders(ctx context.Context, project string, folders []storage.ProjectLocalFolder) error {
	if h.bridge == nil {
		return nil
	}
	status := h.bridge.Status()
	here := map[string]string{}
	for _, f := range folders {
		if f.DeviceID == status.DeviceID {
			here[f.ID] = f.Path
		}
	}
	cfg, changed := machinebridge.ShareProjectFolders(status.Config, project, here)
	if !changed {
		return nil
	}
	if _, err := h.bridge.UpdateConfig(ctx, cfg); err != nil {
		return fmt.Errorf("Jaz Cloud saved the change, but this computer's folder sharing did not update: %w", err)
	}
	return nil
}
