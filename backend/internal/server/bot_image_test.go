package server

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestBotWorkerImages(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace := filepath.Join(root, "workspaces", "default")
	home := filepath.Join(root, "bots", "helper")
	checkout := filepath.Join(workspace, ".worktrees", "design")
	second := checkout + ".1"
	other := checkout + "-other"
	remote := checkout + "-remote"
	shared := checkout + "-shared"
	plain := checkout + ".2"
	unregistered := checkout + ".3"
	project := filepath.Join(workspace, "project")
	for _, dir := range []string{home, checkout, second, other, remote, shared, plain, unregistered} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	worker := func(cwd, bot string) storage.Session {
		return storage.Session{
			ID: "worker-" + filepath.Base(cwd), Slug: filepath.Base(cwd),
			SourceType: storage.SourceBotWorker, SourceID: bot, ParentID: bot,
			RuntimeRef: &storage.RuntimeRef{Cwd: cwd, ProjectPath: project},
		}
	}
	design := worker(checkout, "helper")
	design.RuntimeRef.AdditionalDirectories = []storage.RuntimeDirectory{
		{Cwd: second, ProjectPath: filepath.Join(workspace, "second")},
		{Cwd: plain},
	}
	cloud := worker(remote, "helper")
	cloud.WorkspaceID = "remote"
	unmanaged := worker(shared, "helper")
	unmanaged.RuntimeRef.ProjectPath = shared
	for _, session := range []storage.Session{
		{ID: "helper", Slug: "helper", SourceType: storage.SourceBot, RuntimeRef: &storage.RuntimeRef{Cwd: home}},
		design, worker(other, "another-bot"), cloud, unmanaged,
	} {
		if err := store.SaveSession(session); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.SaveBot(storage.BotRecord{ThreadID: "helper", Kind: bots.KindBot}); err != nil {
		t.Fatal(err)
	}
	events := sessionevents.New()
	service := bots.NewService(store, filepath.Dir(home), nil, nil, nil, nil, nil, events, log.New(io.Discard))
	tools := bots.NewMCPTools(service)
	caller := &mcp.CallToolRequest{Extra: &mcp.RequestExtra{Header: mcpsession.Header("helper")}}
	_, task, err := tools.CreateTask(t.Context(), caller, bots.MCPTaskCreateInput{Request: "Choose a design"})
	if err != nil {
		t.Fatal(err)
	}

	handler := (&Server{Store: store, Workspace: workspace, AuthKey: "test-key"}).Handler()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	write := func(path string, content []byte) {
		t.Helper()
		if err := os.WriteFile(path, content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	light := filepath.Join(checkout, "light.png")
	dark := filepath.Join(second, "dark.png")
	write(light, data.Bytes())
	write(dark, data.Bytes())
	_, _, err = tools.UpdateTask(t.Context(), caller, bots.MCPTaskUpdateInput{
		ID: task.ID, Status: storage.CommitmentWaitingForUser, Message: "![Preview](" + light + ")",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := tools.Send(t.Context(), caller, bots.MCPSendInput{Message: "![Preview](" + dark + ")"}); err != nil {
		t.Fatal(err)
	}
	history, err := store.LoadSessionEvents("helper")
	if err != nil || len(history) != 2 {
		t.Fatalf("bot history = %d events, %v", len(history), err)
	}
	for i, path := range []string{light, dark} {
		event := history[i]
		if event.RoomMessage == nil || event.RoomMessage.Text != "![Preview]("+path+")" {
			t.Fatalf("stored delivery = %+v", event)
		}
		endpoint := "/v1/sessions/" + event.SessionID + "/file"
		param := "path=" + url.QueryEscape(path)
		res := fileRequest(handler, http.MethodPost, endpoint+"/grant?"+param, "test-key")
		var grant ResourceTicket
		if err := json.Unmarshal(res.Body.Bytes(), &grant); err != nil || res.Code != http.StatusOK || grant.Token == "" {
			t.Fatalf("grant for %s = %d %s", path, res.Code, res.Body)
		}
		raw := endpoint + "?raw=1&" + param
		granted := raw + "&image=preview&grant=" + url.QueryEscape(grant.Token)
		for _, request := range []struct{ url, bearer string }{{granted, ""}, {raw, "test-key"}} {
			image := fileRequest(handler, http.MethodGet, request.url, request.bearer)
			if image.Code != http.StatusOK || image.Header().Get("Content-Type") != "image/png" || !bytes.Equal(image.Body.Bytes(), data.Bytes()) {
				t.Fatalf("raw image %s = %d, %d bytes", path, image.Code, image.Body.Len())
			}
		}
		write(path, []byte("private text"))
		if res := fileRequest(handler, http.MethodGet, granted, ""); res.Code != http.StatusBadRequest {
			t.Fatalf("grant read a non-image replacement: %d", res.Code)
		}
	}

	const endpoint = "/v1/sessions/helper/file"
	denied := func(path string) {
		t.Helper()
		res := fileRequest(handler, http.MethodPost, endpoint+"/grant?path="+url.QueryEscape(path), "test-key")
		if res.Code != http.StatusBadRequest {
			t.Fatalf("grant for %s = %d", path, res.Code)
		}
	}
	for _, path := range []string{
		filepath.Join(workspace, "private.png"),
		filepath.Join(other, "private.png"),
		filepath.Join(remote, "private.png"),
		filepath.Join(shared, "private.png"),
		filepath.Join(plain, "private.png"),
		filepath.Join(unregistered, "private.png"),
		filepath.Join(checkout, "note.txt"),
	} {
		write(path, data.Bytes())
		denied(path)
	}
	write(dark, data.Bytes())
	if res := fileRequest(handler, http.MethodPut, endpoint+"?path="+url.QueryEscape(dark), "test-key"); res.Code != http.StatusBadRequest {
		t.Fatalf("write to worker = %d", res.Code)
	}
	if err := os.Rename(second, second+"-moved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, second); err == nil {
		denied(filepath.Join(second, "private.png"))
	} else if !os.IsPermission(err) {
		t.Fatal(err)
	}
}
