package projects_test

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wins/jaz/backend/internal/projects"
	"github.com/wins/jaz/backend/internal/runtimefiles"
	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
	sqlitestore "github.com/wins/jaz/backend/internal/storage/sqlite"
)

func newService(t *testing.T) (*projects.Service, *sqlitestore.Store) {
	t.Helper()
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return projects.New(runtimefiles.New(root), store, sessionevents.New()), store
}

func newThread(t *testing.T, store *sqlitestore.Store, ref *storage.RuntimeRef) string {
	t.Helper()
	session, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, RuntimeRef: ref, WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	return session.ID
}

func spaceOf(t *testing.T, store *sqlitestore.Store, id string) string {
	t.Helper()
	session, err := store.LoadSession(id)
	if err != nil {
		t.Fatal(err)
	}
	return session.SpaceID
}

func saveSetting(t *testing.T, store *sqlitestore.Store, key string, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveSetting("projects", key, data); err != nil {
		t.Fatal(err)
	}
}

func TestMigrateLegacyTurnsSavedFoldersIntoProjects(t *testing.T) {
	service, store := newService(t)
	alpha := filepath.Join(t.TempDir(), "alpha")
	beta := t.TempDir()
	for _, dir := range []string{alpha, filepath.Join(beta, "sub")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	saveSetting(t, store, "list", []string{alpha, beta})
	saveSetting(t, store, "names", map[string]string{beta: "Beta work"})
	inAlpha := newThread(t, store, &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: alpha})
	inBeta := newThread(t, store, &storage.RuntimeRef{Type: storage.RuntimeACP, ProjectPath: beta, Cwd: filepath.Join(beta, "sub")})
	filedByPath := newThread(t, store, &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: t.TempDir()})
	if err := store.SetThreadSpace(filedByPath, alpha); err != nil {
		t.Fatal(err)
	}
	elsewhere := newThread(t, store, &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: t.TempDir()})

	if err := service.MigrateLegacy(); err != nil {
		t.Fatal(err)
	}
	list, err := service.List(false)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].Name != "alpha" || list[1].Name != "Beta work" {
		t.Fatalf("migrated projects = %+v", list)
	}
	folders, err := service.Folders(storage.LocalWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	if folders[list[0].ID] != alpha || folders[list[1].ID] != beta {
		t.Fatalf("folders = %v", folders)
	}
	for thread, want := range map[string]string{inAlpha: list[0].ID, filedByPath: list[0].ID, inBeta: list[1].ID, elsewhere: ""} {
		if got := spaceOf(t, store, thread); got != want {
			t.Fatalf("thread %s filed in %q, want %q", thread, got, want)
		}
	}
	if _, err := store.LoadSetting("projects", "list"); !errors.Is(err, storage.ErrSettingNotFound) {
		t.Fatalf("legacy folders kept after migration: %v", err)
	}

	saveSetting(t, store, "list", []string{alpha})
	if err := service.MigrateLegacy(); err != nil {
		t.Fatal(err)
	}
	if again, err := service.List(false); err != nil || len(again) != 2 {
		t.Fatalf("rerun created duplicates: %+v %v", again, err)
	}
}

func TestDeleteTakesChatsOutAndKeepsTheBoundFolder(t *testing.T) {
	service, store := newService(t)
	project, err := service.Create(projects.Project{Name: "Tenders"})
	if err != nil {
		t.Fatal(err)
	}
	folder := t.TempDir()
	if err := service.BindFolder(storage.LocalWorkspaceID, project.ID, folder); err != nil {
		t.Fatal(err)
	}
	thread := newThread(t, store, nil)
	if err := store.SetThreadSpace(thread, project.ID); err != nil {
		t.Fatal(err)
	}

	if err := service.Delete(project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Get(project.ID); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("deleted project still readable: %v", err)
	}
	if got := spaceOf(t, store, thread); got != "" {
		t.Fatalf("chat still filed in %q", got)
	}
	if folders, _ := service.Folders(storage.LocalWorkspaceID); len(folders) != 0 {
		t.Fatalf("binding kept: %v", folders)
	}
	if _, err := os.Stat(folder); err != nil {
		t.Fatalf("bound folder removed: %v", err)
	}
}

func TestProjectFilesStayInsideTheProject(t *testing.T) {
	service, _ := newService(t)
	project, err := service.Create(projects.Project{Name: "Specs"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.PutFile(project.ID, "notes/pump.md", strings.NewReader("Flow 40 l/s")); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Rename(project.ID, "notes/pump.md", "notes/pump-v2.md"); err != nil {
		t.Fatal(err)
	}
	file, node, err := service.OpenFile(project.ID, "notes/pump-v2.md")
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(file)
	_ = file.Close()
	if err != nil || string(body) != "Flow 40 l/s" || node.SizeBytes != 11 {
		t.Fatalf("read %q %+v %v", body, node, err)
	}

	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	files, err := service.FilesDir(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(files, "link")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := service.OpenFile(project.ID, "link/secret.txt"); err == nil {
		t.Fatal("read through a symlink out of the project")
	}
	if _, err := service.PutFile(project.ID, "../escape.txt", strings.NewReader("x")); !errors.Is(err, projects.ErrInvalidPath) {
		t.Fatalf("write outside the project = %v", err)
	}
	entries, err := service.ListFiles(project.ID, "")
	if err != nil || len(entries) != 1 || entries[0].Path != "notes" || entries[0].Kind != "dir" {
		t.Fatalf("top level = %+v %v", entries, err)
	}

	if err := service.DeleteFile(project.ID, "notes", false); err == nil {
		t.Fatal("removed a folder that still has files")
	}
	if err := service.DeleteFile(project.ID, "notes", true); err != nil {
		t.Fatal(err)
	}
}

func TestFoldersAndWorkdirsArePerWorkspace(t *testing.T) {
	service, _ := newService(t)
	project, err := service.Create(projects.Project{Name: "Plant"})
	if err != nil {
		t.Fatal(err)
	}
	files, err := service.FilesDir(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if dir, err := service.Workdir(storage.LocalWorkspaceID, project.ID); err != nil || dir != files {
		t.Fatalf("unbound Local workdir = %q %v", dir, err)
	}
	if dir, err := service.Workdir("ws-cloud", "space-1"); err != nil || dir != "" {
		t.Fatalf("unbound Cloud workdir = %q %v", dir, err)
	}
	local, cloud := t.TempDir(), t.TempDir()
	if err := service.BindFolder(storage.LocalWorkspaceID, project.ID, local); err != nil {
		t.Fatal(err)
	}
	if err := service.BindFolder("ws-cloud", "space-1", cloud); err != nil {
		t.Fatal(err)
	}
	if dir, _ := service.Workdir(storage.LocalWorkspaceID, project.ID); dir != local {
		t.Fatalf("bound Local workdir = %q", dir)
	}
	if dir, _ := service.Workdir("ws-cloud", "space-1"); dir != cloud {
		t.Fatalf("bound Cloud workdir = %q", dir)
	}
	if folders, _ := service.Folders(storage.LocalWorkspaceID); len(folders) != 1 {
		t.Fatalf("Cloud binding leaked into Local: %v", folders)
	}
	if err := service.BindFolder(storage.LocalWorkspaceID, "prj_0123456789abcdef", local); !errors.Is(err, projects.ErrNotFound) {
		t.Fatalf("bound a missing Local project: %v", err)
	}

	adopted, err := service.AdoptFolder(local)
	if err != nil || adopted.ID != project.ID {
		t.Fatalf("adopting a bound folder = %+v %v", adopted, err)
	}
	fresh := filepath.Join(t.TempDir(), "pumps")
	if err := os.Mkdir(fresh, 0o755); err != nil {
		t.Fatal(err)
	}
	created, err := service.AdoptFolder(fresh)
	if err != nil || created.Name != "pumps" {
		t.Fatalf("adopting a new folder = %+v %v", created, err)
	}
	if id, err := service.ProjectAt(fresh); err != nil || id != created.ID {
		t.Fatalf("ProjectAt = %q %v", id, err)
	}
}

func newBot(t *testing.T, store *sqlitestore.Store, kind string) string {
	t.Helper()
	id := newThread(t, store, nil)
	if err := store.SaveBot(storage.BotRecord{ThreadID: id, WorkspaceID: storage.LocalWorkspaceID, Kind: kind}); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestABotCoordinatesOneProjectAtATime(t *testing.T) {
	service, store := newService(t)
	bot := newBot(t, store, "bot")
	group := newBot(t, store, "group")
	pumps, err := service.Create(projects.Project{Name: "Pumps", CoordinatorBotID: bot})
	if err != nil {
		t.Fatal(err)
	}
	valves, err := service.Create(projects.Project{Name: "Valves"})
	if err != nil {
		t.Fatal(err)
	}
	subtask := storage.Session{ID: "subtask", WorkspaceID: storage.LocalWorkspaceID, SourceType: storage.SourceBotWorker, SourceID: bot}
	if project, err := service.ProjectOf(subtask); err != nil || project != pumps.ID {
		t.Fatalf("the bot's subtask works in %q, %v, want %s", project, err, pumps.ID)
	}
	for botID, want := range map[string]error{bot: projects.ErrCoordinatorUnavailable, group: projects.ErrCoordinatorUnavailable, "missing": projects.ErrCoordinatorNotFound} {
		if _, err := service.Update(valves.ID, projects.Patch{CoordinatorBotID: &botID}); !errors.Is(err, want) {
			t.Fatalf("binding %s to a second project = %v, want %v", botID, err, want)
		}
	}
	none := ""
	if _, err := service.Update(pumps.ID, projects.Patch{CoordinatorBotID: &none}); err != nil {
		t.Fatal(err)
	}
	moved, err := service.Update(valves.ID, projects.Patch{CoordinatorBotID: &bot})
	if err != nil || moved.CoordinatorBotID != bot {
		t.Fatalf("rebinding = %+v, %v", moved, err)
	}
	if project, err := service.ProjectOf(storage.Session{ID: bot, WorkspaceID: storage.LocalWorkspaceID}); err != nil || project != valves.ID {
		t.Fatalf("bot works in %q, %v, want %s", project, err, valves.ID)
	}
}

func TestStatusCanvasKeepsRevisionsInOrder(t *testing.T) {
	service, _ := newService(t)
	project, err := service.Create(projects.Project{Name: "Pumps"})
	if err != nil {
		t.Fatal(err)
	}
	if canvas, err := service.Canvas(project.ID); err != nil || canvas != nil {
		t.Fatalf("new project canvas = %+v, %v", canvas, err)
	}
	zero := int64(0)
	first, err := service.UpdateCanvas(project.ID, projects.CanvasUpdate{HTML: "<p>1</p>", Title: " Pump status ", ExpectedRevision: &zero})
	if err != nil || first.Revision != 1 || first.Title != "Pump status" {
		t.Fatalf("first canvas = %+v, %v", first, err)
	}
	if _, err := service.UpdateCanvas(project.ID, projects.CanvasUpdate{HTML: "<p>stale</p>", ExpectedRevision: &zero}); err == nil || err.Error() != "version conflict" {
		t.Fatalf("stale write = %v", err)
	}
	for in, want := range map[*projects.CanvasUpdate]string{
		{HTML: " "}:                            "html is required",
		{HTML: "\xff"}:                         "html must be valid UTF-8",
		{HTML: strings.Repeat("a", 200<<10+1)}: "html exceeds 200 KiB limit",
		{HTML: "<p/>", Title: strings.Repeat("é", 161)}: "title exceeds 160 characters",
	} {
		if _, err := service.UpdateCanvas(project.ID, *in); err == nil || err.Error() != want {
			t.Fatalf("canvas %.20q = %v, want %q", in.HTML, err, want)
		}
	}
	second, err := service.UpdateCanvas(project.ID, projects.CanvasUpdate{HTML: "<p>2</p>"})
	if err != nil || second.Revision != 2 {
		t.Fatalf("second canvas = %+v, %v", second, err)
	}
	stored, err := service.Canvas(project.ID)
	if err != nil || stored.HTML != "<p>2</p>" || stored.Revision != 2 || stored.Title != "" {
		t.Fatalf("stored canvas = %+v, %v", stored, err)
	}
	reloaded, err := service.Get(project.ID)
	if err != nil || reloaded.StatusCanvasRevision != 2 {
		t.Fatalf("project revision = %+v, %v", reloaded, err)
	}
}
