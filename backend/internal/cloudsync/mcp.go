package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

var ErrMissingCloudThread = errors.New("cloud MCP tool calls require a canonical Cloud thread")

func cloudThreadIDForSession(session storage.Session) string {
	if session.SourceType == storage.SourceCloudLocalExec {
		return strings.TrimSpace(session.SourceID)
	}
	if session.Backend == "cloud" {
		return strings.TrimSpace(session.ID)
	}
	return ""
}

func (s *Service) CallMCP(ctx context.Context, session storage.Session, body json.RawMessage, bindThread bool) (json.RawMessage, int, error) {
	var headers http.Header
	if bindThread {
		threadID := cloudThreadIDForSession(session)
		if threadID == "" {
			return nil, 0, ErrMissingCloudThread
		}
		headers = make(http.Header, 1)
		headers.Set("X-Jaz-Thread-ID", threadID)
	}
	acc, ok := s.currentAccountToken(session.WorkspaceID)
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	return s.clientFor(acc.ID).doJSONWithHeaders(ctx, http.MethodPost, acc.BaseURL, "/v1/mcp", acc.Token, body, headers)
}
