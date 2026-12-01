package projects

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/wins/jaz/backend/internal/mcpsession"
	"github.com/wins/jaz/backend/internal/runtimefiles"
	"github.com/wins/jaz/backend/internal/storage"
	sqlitestore "github.com/wins/jaz/backend/internal/storage/sqlite"
)

func toolRequest(sessionID string) *mcp.CallToolRequest {
	header := http.Header{}
	header.Set(mcpsession.HeaderName, sessionID)
	return &mcp.CallToolRequest{Extra: &mcp.RequestExtra{Header: header}}
}

func TestProjectFileToolsReadTheChatsProject(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	service := New(runtimefiles.New(root), store)
	project, err := service.Create(Project{Name: "Pumps"})
	if err != nil {
		t.Fatal(err)
	}
	long := strings.Repeat("a", readLimit-1) + "é" + "tail"
	for path, body := range map[string]string{"specs/pump.md": "Model P-40\nFlow rate 40 l/s", "long.txt": long, "photo.bin": "\x00\x01"} {
		if _, err := service.PutFile(project.ID, path, strings.NewReader(body)); err != nil {
			t.Fatal(err)
		}
	}
	parent, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetThreadSpace(parent.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	child, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, ParentID: parent.ID, WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	loose, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	tools := &MCPTools{Projects: service, Sessions: store}
	tools.AddTo(mcp.NewServer(&mcp.Implementation{Name: "test"}, nil))

	_, listed, err := tools.list(ctx, toolRequest(child.ID), ListFilesInput{Limit: 1})
	if err != nil || len(listed.Entries) != 1 || listed.Entries[0].Path != "specs" || listed.NextOffset != 1 {
		t.Fatalf("subagent listing = %+v %v", listed, err)
	}
	_, first, err := tools.read(ctx, toolRequest(parent.ID), ReadFileInput{Path: "long.txt"})
	if err != nil || first.NextOffset == nil || *first.NextOffset != readLimit+1 || first.SizeBytes != int64(len(long)) || !strings.HasSuffix(first.Content, "é") {
		t.Fatalf("first page = %d bytes, next %v, size %d, %v", len(first.Content), first.NextOffset, first.SizeBytes, err)
	}
	_, rest, err := tools.read(ctx, toolRequest(parent.ID), ReadFileInput{Path: "long.txt", Offset: *first.NextOffset})
	if err != nil || rest.Content != "tail" || rest.NextOffset != nil {
		t.Fatalf("second page = %+v %v", rest, err)
	}
	if _, _, err := tools.read(ctx, toolRequest(parent.ID), ReadFileInput{Path: "photo.bin"}); !errors.Is(err, ErrNotText) {
		t.Fatalf("binary read = %v", err)
	}
	_, found, err := tools.search(ctx, toolRequest(parent.ID), SearchFilesInput{Query: "RATE 40"})
	if err != nil || len(found.Matches) != 1 || found.Matches[0] != (SearchMatch{Path: "specs/pump.md", Line: 2, Excerpt: "rate 40 l/s"}) {
		t.Fatalf("search = %+v %v", found, err)
	}
	_, named, err := tools.search(ctx, toolRequest(parent.ID), SearchFilesInput{Query: "pump", Path: "specs/pump.md"})
	if err != nil || len(named.Matches) != 1 || named.Matches[0] != (SearchMatch{Path: "specs/pump.md"}) {
		t.Fatalf("file search = %+v %v", named, err)
	}
	if _, _, err := tools.list(ctx, toolRequest(loose.ID), ListFilesInput{}); err == nil {
		t.Fatal("listed files for a chat outside any project")
	}
}

type cloudFiles struct{ workspace, space string }

func (c *cloudFiles) ListSpaceFiles(_ context.Context, workspace, spaceID, _ string) ([]Node, error) {
	c.workspace, c.space = workspace, spaceID
	return []Node{{Path: "brief.md", Name: "brief.md", Kind: "file"}}, nil
}

func (c *cloudFiles) ReadSpaceFile(_ context.Context, workspace, spaceID, _ string, _, _ int64) ([]byte, int64, error) {
	c.workspace, c.space = workspace, spaceID
	return []byte("Cloud brief"), 11, nil
}

func TestProjectFileToolsReadCloudProjectsFromCloud(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	runner, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, WorkspaceID: "ws-cloud"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetThreadSpace(runner.ID, "space-1"); err != nil {
		t.Fatal(err)
	}
	cloud := &cloudFiles{}
	tools := &MCPTools{Projects: New(runtimefiles.New(root), store), Sessions: store, Cloud: cloud}
	_, out, err := tools.read(context.Background(), toolRequest(runner.ID), ReadFileInput{Path: "brief.md"})
	if err != nil || out.Content != "Cloud brief" || out.SizeBytes != 11 || out.NextOffset != nil || cloud.workspace != "ws-cloud" || cloud.space != "space-1" {
		t.Fatalf("cloud read = %+v %v via %+v", out, err, cloud)
	}
}
