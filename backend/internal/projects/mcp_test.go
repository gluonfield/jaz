package projects

import (
	"context"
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
	project, err := service.Create("Pumps", "", "")
	if err != nil {
		t.Fatal(err)
	}
	long := strings.Repeat("a", maxReadBytes) + "tail"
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

	_, listed, err := tools.list(ctx, toolRequest(child.ID), ListFilesInput{})
	files, _ := service.FilesDir(project.ID)
	if err != nil || listed.Dir != files || len(listed.Entries) != 3 || listed.Entries[0].Path != "specs" {
		t.Fatalf("subagent listing = %+v %v", listed, err)
	}
	_, first, err := tools.read(ctx, toolRequest(parent.ID), ReadFileInput{Path: "long.txt"})
	if err != nil || first.NextOffset != maxReadBytes || len(first.Content) != maxReadBytes {
		t.Fatalf("first page next_offset=%d len=%d %v", first.NextOffset, len(first.Content), err)
	}
	_, rest, err := tools.read(ctx, toolRequest(parent.ID), ReadFileInput{Path: "long.txt", Offset: first.NextOffset})
	if err != nil || rest.Content != "tail" || rest.NextOffset != 0 {
		t.Fatalf("second page = %+v %v", rest, err)
	}
	if _, _, err := tools.read(ctx, toolRequest(parent.ID), ReadFileInput{Path: "photo.bin"}); err == nil {
		t.Fatal("read a binary file as text")
	}
	_, found, err := tools.search(ctx, toolRequest(parent.ID), SearchFilesInput{Query: "FLOW RATE"})
	if err != nil || len(found.Matches) != 1 || found.Matches[0] != (SearchMatch{Path: "specs/pump.md", Line: 2, Text: "Flow rate 40 l/s"}) {
		t.Fatalf("search = %+v %v", found, err)
	}
	if _, _, err := tools.list(ctx, toolRequest(loose.ID), ListFilesInput{}); err == nil {
		t.Fatal("listed files for a chat outside any project")
	}
	if _, named, err := tools.list(ctx, toolRequest(loose.ID), ListFilesInput{ProjectID: project.ID, Path: "specs"}); err != nil || len(named.Entries) != 1 {
		t.Fatalf("named project listing = %+v %v", named, err)
	}
}

type cloudFiles struct{ workspace, space string }

func (c *cloudFiles) ListSpaceFiles(_ context.Context, workspace, spaceID, _ string) ([]Node, error) {
	c.workspace, c.space = workspace, spaceID
	return []Node{{Path: "brief.md", Name: "brief.md", Kind: "file"}}, nil
}

func (c *cloudFiles) ReadSpaceFile(_ context.Context, workspace, spaceID, _ string, _, _ int64) ([]byte, error) {
	c.workspace, c.space = workspace, spaceID
	return []byte("Cloud brief"), nil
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
	if err != nil || out.Content != "Cloud brief" || cloud.workspace != "ws-cloud" || cloud.space != "space-1" {
		t.Fatalf("cloud read = %+v %v via %+v", out, err, cloud)
	}
}
