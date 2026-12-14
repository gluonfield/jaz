package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type cloudDeviceExecution struct {
	Target  string `json:"executor_target"`
	GrantID string `json:"device_grant_id,omitempty"`
	Cwd     string `json:"device_cwd,omitempty"`
}

func (s *Server) createCloudDeviceThread(ctx context.Context, bridge cloudThreadCreator, workspace string, req sessions.ThreadCreateRequest, raw json.RawMessage) (json.RawMessage, int, error) {
	target := firstNonEmpty(req.ExecutorTarget, req.MachineID)
	execution := cloudDeviceExecution{Target: target, GrantID: req.DeviceGrantID, Cwd: req.DeviceCwd}
	var machine machinebridge.BridgeStatus
	if s.MachineStatus != nil {
		machine = s.MachineStatus()
	}
	var worktree bool
	if machine.DeviceID != "" && strings.TrimPrefix(target, "device:") == machine.DeviceID {
		var err error
		execution.Cwd, worktree, err = localExecutionFolder(ctx, s.Projects, workspace, req, machine)
		if err != nil {
			return nil, 0, err
		}
	}
	data := sessions.CloudThreadCreateBody(raw)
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
	if saved, err := s.loadCloudDeviceExecution(workspace, id); err != nil || saved.Target != "" {
		return result, status, err
	}
	if worktree {
		if _, err := s.MachineStatus().ExecutionFolder(execution.Cwd, execution.GrantID, execution.Cwd); err != nil {
			return nil, 0, err
		}
		execution.Cwd, err = gitinfo.EnsureProjectWorktree(ctx, execution.Cwd, "cloud-"+id)
		if err != nil {
			return nil, 0, err
		}
	}
	encoded, err := json.Marshal(execution)
	if err != nil {
		return nil, 0, err
	}
	if _, err := s.Store.SaveSetting("cloud_device_execution:"+workspace, id, encoded); err != nil {
		return nil, 0, err
	}
	return result, status, nil
}

func localExecutionFolder(ctx context.Context, service *projects.Service, workspace string, req sessions.ThreadCreateRequest, status machinebridge.BridgeStatus) (string, bool, error) {
	if req.Directory == "" && req.SpaceID != "" {
		folders, err := service.Folders(ctx, workspace, req.SpaceID)
		if err != nil {
			return "", false, err
		}
		if len(folders) > 0 {
			folder := folders[0]
			folder.Path, err = status.ExecutionFolder(folder.Path, req.DeviceGrantID, req.DeviceCwd)
			if err != nil {
				return "", false, err
			}
			return folder.Path, projects.InWorktree(ctx, folder), nil
		}
	}
	path, err := status.ExecutionFolder(req.Directory, req.DeviceGrantID, req.DeviceCwd)
	return path, req.Worktree != nil && *req.Worktree, err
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
