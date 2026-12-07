package projects_test

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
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
	saveNamespacedSetting(t, store, "projects", key, value)
}

func saveNamespacedSetting(t *testing.T, store *sqlitestore.Store, namespace, key string, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveSetting(namespace, key, data); err != nil {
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

	if err := service.MigrateLegacy(t.Context()); err != nil {
		t.Fatal(err)
	}
	list, err := service.List(false)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].Name != "alpha" || list[1].Name != "Beta work" {
		t.Fatalf("migrated projects = %+v", list)
	}
	for i, want := range []string{alpha, beta} {
		folders := list[i].LocalFolders
		if len(folders) != 1 || folders[0].Path != want || !folders[0].IsDefault || folders[0].WorktreeMode != projects.WorktreeOff {
			t.Fatalf("%s folders = %+v", list[i].Name, folders)
		}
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
	if err := service.MigrateLegacy(t.Context()); err != nil {
		t.Fatal(err)
	}
	if again, err := service.List(false); err != nil || len(again) != 2 {
		t.Fatalf("rerun created duplicates: %+v %v", again, err)
	}
}

func TestMigrateLegacyMovesBoundFoldersIntoTheirProjects(t *testing.T) {
	service, store := newService(t)
	bound, err := service.Create(t.Context(), projects.Project{Name: "Tenders"})
	if err != nil {
		t.Fatal(err)
	}
	folder, cloudFolder := t.TempDir(), t.TempDir()
	saveNamespacedSetting(t, store, "cloud_space_folders", storage.LocalWorkspaceID, map[string]string{bound.ID: folder, "prj_0123456789abcdef": t.TempDir()})
	saveNamespacedSetting(t, store, "cloud_space_folders", "ws-cloud", map[string]string{"space-1": cloudFolder})

	for range 2 {
		if err := service.MigrateLegacy(t.Context()); err != nil {
			t.Fatal(err)
		}
		folders, err := service.Folders(t.Context(), storage.LocalWorkspaceID, bound.ID)
		if err != nil {
			t.Fatal(err)
		}
		want := filepath.Base(folder)
		if len(folders) != 1 || folders[0].Path != folder || folders[0].Label != want || !folders[0].IsDefault ||
			folders[0].DeviceID != projects.LocalDevice || folders[0].WorktreeMode != projects.WorktreeOff || !strings.HasPrefix(folders[0].ID, "fld_") {
			t.Fatalf("migrated folders = %+v", folders)
		}
	}
	if _, err := store.LoadSetting("cloud_space_folders", storage.LocalWorkspaceID); !errors.Is(err, storage.ErrSettingNotFound) {
		t.Fatalf("Local bindings kept after migration: %v", err)
	}
	folders, err := service.Folders(t.Context(), "ws-cloud", "space-1")
	if err != nil || len(folders) != 1 || folders[0].Path != cloudFolder || folders[0].WorktreeMode != projects.WorktreeOff {
		t.Fatalf("Cloud fallback folders = %+v %v", folders, err)
	}
}

func TestDeleteTakesChatsOutAndKeepsItsFolders(t *testing.T) {
	service, store := newService(t)
	folder := t.TempDir()
	project, err := service.Create(t.Context(), projects.Project{Name: "Tenders", LocalFolders: []storage.ProjectLocalFolder{{Path: folder}}})
	if err != nil {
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
	if id, err := service.ProjectAt(folder); err != nil || id != "" {
		t.Fatalf("deleted project still owns its folder: %q %v", id, err)
	}
	if _, err := os.Stat(folder); err != nil {
		t.Fatalf("project folder removed: %v", err)
	}
}

func TestProjectFilesStayInsideTheProject(t *testing.T) {
	service, _ := newService(t)
	project, err := service.Create(t.Context(), projects.Project{Name: "Specs"})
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

func gitFolder(t *testing.T, remote string) string {
	t.Helper()
	dir := t.TempDir()
	for _, args := range [][]string{{"init", "-q"}, {"remote", "add", "origin", remote}} {
		if out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	return dir
}

func TestProjectsHoldRepositoriesAndFolders(t *testing.T) {
	service, _ := newService(t)
	repo, plain := gitFolder(t, "git@github.com:acme/pumps.git"), t.TempDir()
	project, err := service.Create(t.Context(), projects.Project{
		Name:         "Plant",
		Repos:        []storage.CloudGitRepoSpec{{Repo: " acme/pumps "}, {Repo: "acme/valves", MountDir: "v"}},
		LocalFolders: []storage.ProjectLocalFolder{{Path: plain, Label: "Specs"}, {Path: repo, IsDefault: true}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := project.Repos; len(got) != 2 || got[0] != (storage.CloudGitRepoSpec{Repo: "acme/pumps", MountDir: "pumps"}) || got[1].MountDir != "v" {
		t.Fatalf("repos = %+v", got)
	}
	folders := project.LocalFolders
	if len(folders) != 2 || folders[0].Label != "Specs" || folders[0].WorktreeMode != projects.WorktreeOff || folders[0].RepoSlug != "" || folders[0].IsDefault ||
		folders[1].Label != filepath.Base(repo) || folders[1].WorktreeMode != projects.WorktreeLazy || folders[1].RepoSlug != "acme/pumps" || !folders[1].IsDefault ||
		folders[0].DeviceID != projects.LocalDevice || folders[0].ID == folders[1].ID {
		t.Fatalf("folders = %+v", folders)
	}
	got, err := service.Get(project.ID)
	if err != nil || len(got.Repos) != 2 || len(got.LocalFolders) != 2 {
		t.Fatalf("stored project = %+v %v", got, err)
	}
	if ordered, err := service.Folders(t.Context(), storage.LocalWorkspaceID, project.ID); err != nil || len(ordered) != 2 || ordered[0].Path != repo {
		t.Fatalf("default not first: %+v %v", ordered, err)
	}
	if !projects.InWorktree(t.Context(), folders[1]) || projects.InWorktree(t.Context(), folders[0]) {
		t.Fatal("worktree placement ignores Git or mode")
	}
	if id, err := service.ProjectAt(plain); err != nil || id != project.ID {
		t.Fatalf("ProjectAt = %q %v", id, err)
	}

	for name, patch := range map[string]projects.Patch{
		"duplicate repo":    {Repos: &[]storage.CloudGitRepoSpec{{Repo: "acme/pumps"}, {Repo: "ACME/pumps", MountDir: "other"}}},
		"duplicate mount":   {Repos: &[]storage.CloudGitRepoSpec{{Repo: "a/jaz"}, {Repo: "b/jaz"}}},
		"not owner/name":    {Repos: &[]storage.CloudGitRepoSpec{{Repo: "pumps"}}},
		"missing folder":    {LocalFolders: &[]storage.ProjectLocalFolder{{Path: filepath.Join(plain, "missing")}}},
		"duplicate folder":  {LocalFolders: &[]storage.ProjectLocalFolder{{Path: plain}, {Path: plain + "/"}}},
		"two defaults":      {LocalFolders: &[]storage.ProjectLocalFolder{{Path: plain, IsDefault: true}, {Path: repo, IsDefault: true}}},
		"other device":      {LocalFolders: &[]storage.ProjectLocalFolder{{Path: plain, DeviceID: "jaz-studio"}}},
		"unknown worktrees": {LocalFolders: &[]storage.ProjectLocalFolder{{Path: plain, WorktreeMode: "sometimes"}}},
	} {
		if _, err := service.Update(t.Context(), project.ID, patch); !errors.Is(err, projects.ErrInvalidSources) {
			t.Fatalf("%s = %v, want invalid", name, err)
		}
	}

	updated, err := service.Update(t.Context(), project.ID, projects.Patch{LocalFolders: &[]storage.ProjectLocalFolder{folders[0]}, Repos: &[]storage.CloudGitRepoSpec{}})
	if err != nil || len(updated.Repos) != 0 || len(updated.LocalFolders) != 1 || updated.LocalFolders[0].ID != folders[0].ID || !updated.LocalFolders[0].IsDefault {
		t.Fatalf("replaced lists = %+v %v", updated, err)
	}
	if err := os.Remove(plain); err != nil {
		t.Fatal(err)
	}
	if left, err := service.Folders(t.Context(), storage.LocalWorkspaceID, project.ID); err != nil || len(left) != 0 {
		t.Fatalf("missing folder still offered: %+v %v", left, err)
	}

	adopted, err := service.AdoptFolder(t.Context(), repo)
	if err != nil || adopted.Name != filepath.Base(repo) || len(adopted.LocalFolders) != 1 || adopted.LocalFolders[0].RepoSlug != "acme/pumps" {
		t.Fatalf("adopting a new folder = %+v %v", adopted, err)
	}
	if again, err := service.AdoptFolder(t.Context(), repo); err != nil || again.ID != adopted.ID {
		t.Fatalf("adopting a project's folder = %+v %v", again, err)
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
	pumps, err := service.Create(t.Context(), projects.Project{Name: "Pumps", CoordinatorBotID: bot})
	if err != nil {
		t.Fatal(err)
	}
	valves, err := service.Create(t.Context(), projects.Project{Name: "Valves"})
	if err != nil {
		t.Fatal(err)
	}
	subtask := storage.Session{ID: "subtask", WorkspaceID: storage.LocalWorkspaceID, SourceType: storage.SourceBotWorker, SourceID: bot}
	if project, err := service.ProjectOf(subtask); err != nil || project != pumps.ID {
		t.Fatalf("the bot's subtask works in %q, %v, want %s", project, err, pumps.ID)
	}
	for botID, want := range map[string]error{bot: projects.ErrCoordinatorUnavailable, group: projects.ErrCoordinatorUnavailable, "missing": projects.ErrCoordinatorNotFound} {
		if _, err := service.Update(t.Context(), valves.ID, projects.Patch{CoordinatorBotID: &botID}); !errors.Is(err, want) {
			t.Fatalf("binding %s to a second project = %v, want %v", botID, err, want)
		}
	}
	none := ""
	if _, err := service.Update(t.Context(), pumps.ID, projects.Patch{CoordinatorBotID: &none}); err != nil {
		t.Fatal(err)
	}
	moved, err := service.Update(t.Context(), valves.ID, projects.Patch{CoordinatorBotID: &bot})
	if err != nil || moved.CoordinatorBotID != bot {
		t.Fatalf("rebinding = %+v, %v", moved, err)
	}
	if project, err := service.ProjectOf(storage.Session{ID: bot, WorkspaceID: storage.LocalWorkspaceID}); err != nil || project != valves.ID {
		t.Fatalf("bot works in %q, %v, want %s", project, err, valves.ID)
	}
}

func TestStatusCanvasKeepsRevisionsInOrder(t *testing.T) {
	service, _ := newService(t)
	project, err := service.Create(t.Context(), projects.Project{Name: "Pumps"})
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
