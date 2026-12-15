package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

var ErrMissingCloudThread = errors.New("cloud MCP tool calls require a canonical Cloud thread")

func (s *Service) CallMCP(ctx context.Context, session storage.Session, body json.RawMessage) (json.RawMessage, int, error) {
	if session.Backend != "cloud" || session.ID == "" {
		return nil, 0, ErrMissingCloudThread
	}
	headers := make(http.Header, 1)
	headers.Set("X-Jaz-Thread-ID", session.ID)
	acc, ok := s.currentAccountToken(session.WorkspaceID)
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	return s.clientFor(acc.ID).doJSONWithHeaders(ctx, http.MethodPost, acc.BaseURL, "/v1/mcp", acc.Token, body, headers)
}
