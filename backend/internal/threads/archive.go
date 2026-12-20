package threads

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type ArchiveRequest struct {
	ThreadID string `json:"threadId" jsonschema:"Jaz thread ID or slug."`
}

type ArchiveResponse struct {
	ThreadID string `json:"threadId"`
	Title    string `json:"title,omitempty"`
	Archived bool   `json:"archived"`
}

// WithArchive sets how archive_thread archives an idle thread. It returns
// storage.ErrThreadRunning while the thread or a child thread runs.
func (s *Service) WithArchive(archive func(id string) error) *Service {
	s.archive = archive
	return s
}

func (s *Service) ArchiveMCP(ctx context.Context, req *mcp.CallToolRequest, input ArchiveRequest) (*mcp.CallToolResult, ArchiveResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, ArchiveResponse{}, err
	}
	caller := mcpsession.SessionID(req)
	if caller == "" {
		return nil, ArchiveResponse{}, errors.New("archive_thread requires a current Jaz thread")
	}
	ref := strings.TrimSpace(input.ThreadID)
	if ref == "" {
		return nil, ArchiveResponse{}, errors.New("threadId is required")
	}
	target, err := s.context.LoadSession(ref)
	if err != nil {
		return nil, ArchiveResponse{}, err
	}
	switch {
	case storage.NormalizeWorkspaceID(target.WorkspaceID) != storage.NormalizeWorkspaceID(s.workspaceForRequest(req)):
		return nil, ArchiveResponse{}, fmt.Errorf("%w: %s", storage.ErrSessionNotFound, ref)
	case target.ID == caller:
		return nil, ArchiveResponse{}, errors.New("the current thread cannot archive itself")
	case target.SourceType == storage.SourceBot || target.SourceType == storage.SourceBotMember:
		return nil, ArchiveResponse{}, errors.New("a bot's chat cannot be archived")
	}
	if err := s.archive(target.ID); errors.Is(err, storage.ErrThreadRunning) {
		return nil, ArchiveResponse{}, errors.New("the thread or one of its child threads is still running; stop it with stop_thread or wait for it before archiving")
	} else if err != nil {
		return nil, ArchiveResponse{}, err
	}
	return nil, ArchiveResponse{ThreadID: target.ID, Title: target.Title, Archived: true}, nil
}
