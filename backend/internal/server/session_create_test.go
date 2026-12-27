package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/transcript"
)

func TestDeviceChatWithChosenWorkingFolder(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	chosen := filepath.Join(root, "checkout")
	if err := os.Mkdir(chosen, 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	service := projects.New(runtimefiles.New(root), store, sessionevents.New())
	machine := machinebridge.BridgeStatus{Connected: true, Config: machinebridge.ShareConfig{
		Enabled: true, AllowExec: true,
		Grants: []machinebridge.FolderGrant{
			{ID: "work", RootPath: root, Mode: machinebridge.AccessReadWrite},
			{ID: "other", RootPath: t.TempDir(), Mode: machinebridge.AccessReadWrite},
		},
	}}
	req := sessionsapi.ThreadCreateRequest{CreateRequest: sessionsapi.CreateRequest{
		SpaceID: "project", DeviceGrantID: "work", DeviceCwd: chosen,
	}}
	resolve := func() (string, bool, error) {
		return localExecutionFolder(t.Context(), service, "cloud", req, machine)
	}
	if path, worktree, err := resolve(); err != nil || path != chosen || worktree {
		t.Errorf("working folder = %q, worktree = %t, error = %v", path, worktree, err)
	}
	req.DeviceGrantID = "other"
	if _, _, err := resolve(); !errors.Is(err, machinebridge.ErrAccessDenied) {
		t.Errorf("accepted mismatched grant: %v", err)
	}
	req.DeviceGrantID = "work"
	service.CloudFolders = func(context.Context, string, string) ([]storage.ProjectLocalFolder, error) {
		return []storage.ProjectLocalFolder{{Path: root}}, nil
	}
	if _, _, err := resolve(); !errors.Is(err, machinebridge.ErrAccessDenied) {
		t.Errorf("ignored changed project folder: %v", err)
	}
}

func TestCreateACPSessionUsesTitleForInitialSlug(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{spawnStore: store}

	body := `{"runtime":"acp","agent":"claude","title":"Repair thread title slugs","directory":"repo","worktree":true}`
	req := httptest.NewRequest(http.MethodPost, "/v1/threads", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	(&Server{Store: store, ACP: manager, Projects: projects.New(runtimefiles.New(t.TempDir()), store, sessionevents.New())}).Handler().ServeHTTP(res, req)

	if res.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	if manager.created.Title != "Repair thread title slugs" {
		t.Fatalf("create request = %#v, want title forwarded", manager.created)
	}
	var session storage.Session
	if err := json.Unmarshal(res.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}
	if session.Slug != "repair-thread-title-slugs" {
		t.Fatalf("slug = %q, want task-derived slug", session.Slug)
	}
	if session.ModelProvider != acp.AgentClaude {
		t.Fatalf("model provider = %q, want %q", session.ModelProvider, acp.AgentClaude)
	}
}

func TestProjectlessChatsKeepSeparateFilesAfterRestart(t *testing.T) {
	root := t.TempDir()
	t.Chdir(filepath.Dir(root))
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	cfg := acp.Config{
		Root:      filepath.Base(root),
		Workspace: filepath.Join(root, "workspaces", "default"),
		Agents:    map[string]acp.AgentConfig{"fake": {Command: "fake"}},
	}
	manager := acp.NewManager(store, cfg, nil)
	t.Cleanup(manager.Close)
	handler := (&Server{Store: store, ACP: manager, Projects: projects.New(runtimefiles.New(t.TempDir()), store, sessionevents.New()), Root: root, Workspace: cfg.Workspace}).Handler()
	var sessions []storage.Session
	contents := []string{"first chat", "second chat"}
	for i, body := range []string{`{"agent":"fake"}`, `{"agent":"fake","directory":"  "}`} {
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/v1/threads", strings.NewReader(body)))
		if res.Code != http.StatusCreated {
			t.Fatalf("create status = %d, body = %s", res.Code, res.Body.String())
		}
		var session storage.Session
		if err := json.Unmarshal(res.Body.Bytes(), &session); err != nil {
			t.Fatal(err)
		}
		want := filepath.Join(root, "chats", session.ID)
		if session.RuntimeRef == nil || session.RuntimeRef.Cwd != want || session.RuntimeRef.ProjectPath != "" {
			t.Fatalf("runtime ref = %#v, want cwd %q and no project", session.RuntimeRef, want)
		}
		if err := os.WriteFile(filepath.Join(want, "result.txt"), []byte(contents[i]), 0o600); err != nil {
			t.Fatal(err)
		}
		sessions = append(sessions, session)
	}
	if err := store.UpdateSessionTitle(sessions[0].ID, "Renamed chat"); err != nil {
		t.Fatal(err)
	}
	if err := store.SetArchived(sessions[0].ID, true); err != nil {
		t.Fatal(err)
	}
	if err := store.SetArchived(sessions[0].ID, false); err != nil {
		t.Fatal(err)
	}
	manager.Close()
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	handler = (&Server{Store: store, Root: root, Workspace: cfg.Workspace}).Handler()
	for i, session := range sessions {
		loaded, err := store.LoadSession(session.ID)
		if err != nil {
			t.Fatal(err)
		}
		if loaded.RuntimeRef.Cwd != session.RuntimeRef.Cwd || loaded.RuntimeRef.ProjectPath != "" {
			t.Fatalf("directory changed after restart: %#v", loaded.RuntimeRef)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/v1/sessions/"+session.ID+"/file?path=result.txt&raw=1", nil))
		if res.Code != http.StatusOK || res.Body.String() != contents[i] {
			t.Fatalf("file for chat %s = %d %q, want %q", session.ID, res.Code, res.Body.String(), contents[i])
		}
	}
}

func TestNewThreadOpensWhileAgentStarts(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	workspace := filepath.Join(root, "workspace")
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	silentAgent := acp.AgentConfig{Command: "/bin/sh", Args: []string{"-c", "cat >/dev/null"}, Model: "opus"}
	manager := acp.NewManager(store, acp.Config{
		Root:      root,
		Workspace: workspace,
		Agents:    map[string]acp.AgentConfig{acp.AgentClaude: silentAgent},
	}, nil)
	t.Cleanup(manager.Close)
	handler := (&Server{Store: store, ACP: manager, Projects: projects.New(runtimefiles.New(t.TempDir()), store, sessionevents.New()), Routes: Routes{{
		Pattern: "GET /v1/threads/{id}/messages",
		Handler: sessionsapi.NewMessagesHandler(transcript.NewService(store, manager)),
	}}}).Handler()
	serve := func(method, path, body string) []byte {
		t.Helper()
		res := httptest.NewRecorder()
		done := make(chan struct{})
		go func() {
			handler.ServeHTTP(res, httptest.NewRequest(method, path, strings.NewReader(body)))
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatalf("%s %s waited for the agent to start", method, path)
		}
		if res.Code < 200 || res.Code >= 300 {
			t.Fatalf("%s %s status = %d, body = %s", method, path, res.Code, res.Body.String())
		}
		return res.Body.Bytes()
	}

	var session storage.Session
	if err := json.Unmarshal(serve(http.MethodPost, "/v1/threads", `{"agent":"claude"}`), &session); err != nil {
		t.Fatal(err)
	}
	serve(http.MethodPost, "/v1/threads/"+session.ID+"/queue", `{"op":"append","message":{"text":"hello"}}`)
	var view struct {
		Session  storage.Session `json:"session"`
		ACPState string          `json:"acp_state"`
	}
	if err := json.Unmarshal(serve(http.MethodGet, "/v1/threads/"+session.ID+"/messages", ""), &view); err != nil {
		t.Fatal(err)
	}
	if view.Session.Status != storage.StatusRunning || view.ACPState != acp.StateStarting {
		t.Fatalf("thread status = %q, acp state = %q; want running while the agent starts", view.Session.Status, view.ACPState)
	}
}

func TestCreateACPSessionFixesTheArtifactSurface(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{spawnStore: store}
	create := func(surface string) *httptest.ResponseRecorder {
		body := `{"runtime":"acp","agent":"claude","artifact_surface":"` + surface + `"}`
		req := httptest.NewRequest(http.MethodPost, "/v1/threads", strings.NewReader(body))
		res := httptest.NewRecorder()
		(&Server{Store: store, ACP: manager, Projects: projects.New(runtimefiles.New(t.TempDir()), store, sessionevents.New())}).Handler().ServeHTTP(res, req)
		return res
	}

	if res := create("canvas"); res.Code != http.StatusCreated || manager.created.ArtifactSurface != "canvas" {
		t.Fatalf("status = %d, surface = %q, body = %s", res.Code, manager.created.ArtifactSurface, res.Body.String())
	}
	if res := create("atlas"); res.Code != http.StatusCreated || manager.created.ArtifactSurface != "atlas" || manager.created.SpaceID != "" {
		t.Fatalf("standalone Atlas: %d %s", res.Code, res.Body)
	}
	if res := create("widget"); res.Code != http.StatusBadRequest {
		t.Fatalf("widget surface status = %d, want 400: loop widgets are not a thread mode", res.Code)
	}
}

func TestCloudRejectsNativeExecutionAndStaleWorkspace(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	manager := acp.NewManager(store, acp.Config{Root: root, Agents: acp.BuiltinAgents()}, nil)
	defer manager.Close()
	cloud := &switchableCloudBridge{active: "workspace-a"}
	handler := (&Server{Root: root, Store: store, ACP: manager, Projects: projects.New(runtimefiles.New(t.TempDir()), store, sessionevents.New()), Cloud: cloud}).Handler()
	create := func(workspaceID, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/v1/threads", strings.NewReader(body))
		req.Header.Set("X-Jaz-Cloud-Workspace", workspaceID)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	const native = `{"agent":"codex","cloud_credential_profile_id":"acp:codex"}`
	for _, body := range []string{native, `{"agent":"codex","execution_mode":"local_acp"}`} {
		if rec := create("workspace-a", body); rec.Code != http.StatusBadRequest {
			t.Fatalf("Cloud native request returned %d: %s", rec.Code, rec.Body)
		}
	}
	for _, suffix := range []string{"interactive-response", "permission"} {
		rec := canonicalRequest(handler, http.MethodPost, "/v1/sessions/cloud-thread/"+suffix, `{"text":"answer"}`)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("direct Cloud %s = %d %s", suffix, rec.Code, rec.Body)
		}
	}
	sessions, err := store.ListSessions(storage.SessionFilter{WorkspaceID: "workspace-a", IncludeSourced: true})
	if err != nil || len(sessions) != 0 {
		t.Fatalf("failed Cloud create persisted Local sessions: %+v, %v", sessions, err)
	}
	cloud.active = "workspace-b"
	if rec := create("workspace-a", native); rec.Code != http.StatusConflict {
		t.Fatalf("stale create returned %d: %s", rec.Code, rec.Body)
	}
	const mixed = `{"agent":"codex","backend":"cloud","cloud_credential_profile_id":"acp:codex"}`
	if rec := create("workspace-b", mixed); rec.Code != http.StatusBadRequest {
		t.Fatalf("mixed launch returned %d: %s", rec.Code, rec.Body)
	}
}

func TestCreateLocalChatRunsInItsProject(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	workspace := filepath.Join(root, "workspace")
	repo, plain := filepath.Join(workspace, "repo"), filepath.Join(workspace, "plain")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(plain, 0o755); err != nil {
		t.Fatal(err)
	}
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), "git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git(repo, "init", "-q", "-b", "main")
	git(repo, "-c", "user.email=fixture@example.test", "-c", "user.name=Fixture", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "initial")
	service := projects.New(runtimefiles.New(root), store, sessionevents.New())
	folders := []storage.ProjectLocalFolder{{Path: plain}, {Path: repo, IsDefault: true}}
	project, err := service.Create(t.Context(), projects.Project{Name: "Pumps", LocalFolders: folders})
	if err != nil {
		t.Fatal(err)
	}
	folders[1].WorktreeMode = projects.WorktreeOff
	inPlace, err := service.Create(t.Context(), projects.Project{Name: "In place", LocalFolders: folders[1:]})
	if err != nil {
		t.Fatal(err)
	}
	manager := acp.NewManager(store, acp.Config{Root: root, Workspace: workspace, Agents: map[string]acp.AgentConfig{"fake": {}}}, nil)
	t.Cleanup(manager.Close)
	handler := (&Server{Store: store, ACP: manager, Projects: service, Workspace: workspace}).Handler()
	response := canonicalRequest(handler, http.MethodPost, "/v1/threads", fmt.Sprintf(`{"agent":"fake","space_id":%q,"artifact_surface":"atlas"}`, inPlace.ID))
	var atlas storage.Session
	if response.Code != http.StatusCreated || json.Unmarshal(response.Body.Bytes(), &atlas) != nil || atlas.SpaceID != inPlace.ID || atlas.RuntimeRef == nil || atlas.RuntimeRef.ArtifactSurface != "atlas" {
		t.Fatalf("create Atlas: %d %s", response.Code, response.Body)
	}
	for _, tc := range []struct {
		name, project, choice string
		wantWorktree          bool
	}{
		{"saved default", project.ID, "", true},
		{"explicit off", project.ID, `,"worktree":false`, false},
		{"explicit on", inPlace.ID, `,"worktree":true`, true},
		{"saved in place", inPlace.ID, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := fmt.Sprintf(`{"agent":"fake","space_id":%q%s}`, tc.project, tc.choice)
			response := canonicalRequest(handler, http.MethodPost, "/v1/threads", body)
			if response.Code != http.StatusCreated {
				t.Fatalf("create = %d: %s", response.Code, response.Body)
			}
			var created storage.Session
			if err := json.Unmarshal(response.Body.Bytes(), &created); err != nil {
				t.Fatal(err)
			}
			saved, err := store.LoadSession(created.ID)
			if err != nil {
				t.Fatal(err)
			}
			wantCwd, wantBranch := repo, "main"
			if tc.wantWorktree {
				wantCwd, wantBranch = filepath.Join(workspace, ".worktrees", saved.Slug), "jaz/"+saved.Slug
			}
			if saved.SpaceID != tc.project || saved.RuntimeRef == nil || saved.RuntimeRef.Cwd != wantCwd || saved.RuntimeRef.ProjectPath != repo {
				t.Fatalf("project or runtime placement = %q, %+v, want %q in %q", saved.SpaceID, saved.RuntimeRef, tc.project, wantCwd)
			}
			if got := git(saved.RuntimeRef.Cwd, "branch", "--show-current"); got != wantBranch {
				t.Fatalf("branch = %q, want %q", got, wantBranch)
			}
			if tc.project == project.ID {
				other := saved.RuntimeRef.AdditionalDirectories
				if len(other) != 1 || other[0].Cwd != plain {
					t.Fatalf("additional directories = %+v, want %q", other, plain)
				}
			}
		})
	}
	response = canonicalRequest(handler, http.MethodPost, "/v1/threads", fmt.Sprintf(`{"agent":"fake","directory":%q}`, plain))
	var created storage.Session
	if err := json.Unmarshal(response.Body.Bytes(), &created); err != nil || response.Code != http.StatusCreated || created.SpaceID != project.ID {
		t.Fatalf("chat in a project folder = %d %s (%v)", response.Code, response.Body, err)
	}
	response = canonicalRequest(handler, http.MethodPost, "/v1/threads", `{"agent":"fake","space_id":"prj_0000000000000000"}`)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("chat in a missing project = %d, want 400", response.Code)
	}
}
