package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/projects"
)

func (s *Server) createCloudThread(ctx context.Context, bridge cloudThreadCreator, workspace string, req sessions.ThreadCreateRequest, raw json.RawMessage) (json.RawMessage, int, error) {
	target := firstNonEmpty(req.ExecutorTarget, req.MachineID)
	var machine machinebridge.BridgeStatus
	if target != "" && target != "cloud" && s.MachineStatus != nil {
		var err error
		machine, err = s.MachineStatus(workspace)
		if err != nil {
			return nil, 0, err
		}
	}
	if target == "" || target == "cloud" || machine.DeviceID == "" || strings.TrimPrefix(target, "device:") != machine.DeviceID {
		return bridge.CreateCanonicalThread(ctx, workspace, target, sessions.CloudThreadCreateBody(raw, ""))
	}
	cwd, worktree, err := localExecutionFolder(ctx, s.Projects, workspace, req, machine)
	if err != nil {
		return nil, 0, err
	}
	if worktree {
		key := firstNonEmpty(optionalRequestID(req.IdempotencyKey), optionalRequestID(req.ClientMessageID))
		if key == "" {
			key = s.Store.NewSessionID()
		}
		slug := fmt.Sprintf("cloud-%.16x", sha256.Sum256([]byte(workspace+"\x00"+key)))
		defer s.lockSession(slug)()
		cwd, err = gitinfo.EnsureProjectWorktree(ctx, cwd, slug)
		if err != nil {
			return nil, 0, err
		}
	}
	return bridge.CreateCanonicalThread(ctx, workspace, target, sessions.CloudThreadCreateBody(raw, cwd))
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
	path, err := status.ExecutionFolder(firstNonEmpty(req.Directory, req.DeviceCwd), req.DeviceGrantID, req.DeviceCwd)
	return path, req.Worktree != nil && *req.Worktree, err
}
