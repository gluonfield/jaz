package jaztools

import (
	"context"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/wins/jaz/backend/internal/storage"
)

func (s *Service) ToolCount(ctx context.Context, session storage.Session, policy string) (int, error) {
	transport, serverTransport := mcp.NewInMemoryTransports()
	server, err := s.server(s.surfaceFor(session, policy)).Connect(ctx, serverTransport, nil)
	if err != nil {
		return 0, err
	}
	defer server.Close()
	client := mcp.NewClient(&mcp.Implementation{Name: "jaz-catalog"}, nil)
	conn, err := client.Connect(ctx, transport, nil)
	if err != nil {
		return 0, err
	}
	defer conn.Close()
	count := 0
	for _, err := range conn.Tools(ctx, nil) {
		if err != nil {
			return 0, err
		}
		count++
	}
	return count, nil
}
