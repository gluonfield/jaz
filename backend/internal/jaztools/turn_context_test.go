package jaztools

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/prompt"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestTurnContextToolReadsTheCurrentJournal(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	thread, err := store.CreateSession(storage.CreateSession{Slug: "context"})
	if err != nil {
		t.Fatal(err)
	}
	const contextText = "Current project mentions $fixture-review."
	input := prompt.Freeze(prompt.Sections{{Kind: prompt.Project, Text: contextText}}, "hi")
	if err := store.StartSessionTurn(thread.ID, storage.Turn{Prompt: &storage.TurnPrompt{Input: &input, Message: "hi"}}); err != nil {
		t.Fatal(err)
	}

	service := &Service{sessions: store}
	server := service.newServer(searchWorkerSurface)
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
		return server
	}, &mcp.StreamableHTTPOptions{JSONResponse: true})
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set(mcpsession.HeaderName, thread.ID)
		handler.ServeHTTP(w, r)
	}))
	defer host.Close()
	client, err := mcp.NewClient(&mcp.Implementation{Name: "fixture"}, nil).Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint: host.URL, DisableStandaloneSSE: true,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	result, err := client.CallTool(t.Context(), &mcp.CallToolParams{Name: "get_turn_context", Arguments: struct{}{}})
	if err != nil || result.IsError || len(result.Content) == 0 {
		t.Fatalf("turn context unavailable: %+v, %v", result, err)
	}
	text, ok := result.Content[0].(*mcp.TextContent)
	if !ok || text.Text != contextText {
		t.Fatalf("unexpected turn context: %+v", result.Content)
	}
}
