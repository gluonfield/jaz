package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

var errNoDevice = errors.New("connect this computer to Jaz Cloud to add its folders")

type projectFolders struct {
	entries []storage.ProjectLocalFolder
	before  machinebridge.BridgeStatus
}

// completeFolders completes a Cloud project's folders on this computer before
// Cloud stores them. Folders on the owner's other computers pass through.
func (h *ProjectsHandler) completeFolders(ctx context.Context, folders []storage.ProjectLocalFolder) (projectFolders, error) {
	if h.bridge != nil {
		status, err := h.bridge.Status(sessioncontext.WorkspaceID(ctx))
		if err != nil {
			return projectFolders{}, err
		}
		entries, err := projects.NormalizeFolders(ctx, status.DeviceID, folders)
		return projectFolders{entries: entries, before: status}, err
	}
	if slices.ContainsFunc(folders, func(f storage.ProjectLocalFolder) bool { return f.DeviceID == "" }) {
		return projectFolders{}, errNoDevice
	}
	return projectFolders{entries: folders}, nil
}

// Only folders submitted on this computer can authorize new grants. A nil
// slice leaves grants unchanged, an empty one revokes this project's grants.
func (h *ProjectsHandler) completePatch(ctx context.Context, body json.RawMessage) (json.RawMessage, projectFolders, error) {
	var patch map[string]json.RawMessage
	if err := json.Unmarshal(body, &patch); err != nil {
		return nil, projectFolders{}, err
	}
	raw, ok := patch["local_folders"]
	if !ok || string(raw) == "null" {
		return body, projectFolders{}, nil
	}
	var folders []storage.ProjectLocalFolder
	if err := json.Unmarshal(raw, &folders); err != nil {
		return nil, projectFolders{}, err
	}
	change, err := h.completeFolders(ctx, folders)
	if err != nil {
		return nil, projectFolders{}, err
	}
	if patch["local_folders"], err = json.Marshal(change.entries); err != nil {
		return nil, projectFolders{}, err
	}
	body, err = json.Marshal(patch)
	return body, change, err
}

// shareFolders brings the grants that let a Cloud project's chats into its
// folders on this computer in line with the folders Cloud stored for it.
func (h *ProjectsHandler) shareFolders(ctx context.Context, project string, change projectFolders) error {
	if h.bridge == nil {
		return nil
	}
	workspace := sessioncontext.WorkspaceID(ctx)
	here := map[string]string{}
	for _, f := range change.entries {
		if f.DeviceID == change.before.DeviceID {
			here[f.ID] = f.Path
		}
	}
	_, err := h.bridge.EditConfig(ctx, workspace, func(cfg *machinebridge.ShareConfig) error {
		before := change.before.Config
		if len(here) > 0 && (before.Enabled != cfg.Enabled || !slices.Equal(before.Grants, cfg.Grants)) {
			return fmt.Errorf("%w: folder permissions changed while saving the project", machinebridge.ErrConflict)
		}
		return cfg.ShareProjectFolders(project, here)
	})
	if err != nil {
		return fmt.Errorf("Jaz Cloud saved the change, but this computer's folder sharing did not update: %w", err)
	}
	return nil
}
