package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type cloudDeviceExecution struct {
	Target  string `json:"executor_target"`
	GrantID string `json:"device_grant_id,omitempty"`
	Cwd     string `json:"device_cwd,omitempty"`
}

func (s *Server) createCloudDeviceThread(ctx context.Context, bridge cloudThreadCreator, workspace string, req sessions.ThreadCreateRequest, raw json.RawMessage) (json.RawMessage, int, error) {
	var worktree bool
	if req.Directory == "" && req.SpaceID != "" {
		folders, err := s.Projects.Folders(ctx, workspace, req.SpaceID)
		if err != nil {
			return nil, 0, err
		}
		if len(folders) > 0 {
			req.Directory, worktree = folders[0].Path, projects.InWorktree(ctx, folders[0])
		}
	}
	if req.Worktree != nil {
		worktree = *req.Worktree
	}
	if req.Directory != "" || worktree {
		dir, err := pathsafe.ExistingDir(req.Directory)
		if err != nil {
			return nil, 0, err
		}
		req.Directory = dir
	}
	data := sessions.CloudThreadCreateBody(raw)
	target := firstNonEmpty(req.ExecutorTarget, req.MachineID)
	result, status, err := bridge.CreateCanonicalThread(ctx, workspace, target, data)
	if err != nil {
		return nil, status, err
	}
	id, err := canonicalCloudID(result)
	if err != nil {
		return nil, 0, err
	}
	unlock := s.lockSession(id)
	defer unlock()
	exec, err := s.loadCloudDeviceExecution(workspace, id)
	if err != nil || exec.Target != "" {
		return result, status, err
	}
	exec = cloudDeviceExecution{Target: target, GrantID: req.DeviceGrantID, Cwd: req.Directory}
	if worktree {
		slug := "cloud-" + id
		exec.Cwd = filepath.Join(req.Directory, ".worktrees", slug)
		if info, statErr := os.Stat(exec.Cwd); statErr != nil || !info.IsDir() {
			exec.Cwd, _, err = gitinfo.AddWorktree(ctx, req.Directory, req.Directory, slug, "")
			if err != nil {
				return nil, 0, err
			}
		}
	}
	encoded, err := json.Marshal(exec)
	if err != nil {
		return nil, 0, err
	}
	if _, err := s.Store.SaveSetting("cloud_device_execution:"+workspace, id, encoded); err != nil {
		return nil, 0, err
	}
	return result, status, nil
}

var errDeviceOpeningTurn = errors.New("open a device thread before submitting its first turn")

func (s *Server) loadCloudDeviceExecution(workspace, threadID string) (cloudDeviceExecution, error) {
	var exec cloudDeviceExecution
	setting, err := s.Store.LoadSetting("cloud_device_execution:"+workspace, threadID)
	if errors.Is(err, storage.ErrSettingNotFound) {
		return exec, nil
	}
	if err != nil {
		return exec, err
	}
	err = json.Unmarshal(setting.Value, &exec)
	return exec, err
}

func (exec cloudDeviceExecution) apply(body json.RawMessage) (json.RawMessage, error) {
	if exec.Target == "" {
		return body, nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(body, &fields); err != nil || fields == nil {
		return nil, fmt.Errorf("turn requires a JSON object")
	}
	if target := fields["executor_target"]; len(target) > 0 && string(target) != "null" && string(target) != `""` {
		return body, nil
	}
	if machine := fields["machine_id"]; len(machine) > 0 && string(machine) != "null" && string(machine) != `""` {
		return body, nil
	}
	fields["executor_target"], _ = json.Marshal(exec.Target)
	if exec.GrantID != "" {
		fields["device_grant_id"], _ = json.Marshal(exec.GrantID)
	}
	if exec.Cwd != "" {
		fields["device_cwd"], _ = json.Marshal(exec.Cwd)
	}
	return json.Marshal(fields)
}
