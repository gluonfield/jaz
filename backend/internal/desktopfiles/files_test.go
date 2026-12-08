package desktopfiles

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestDesktopFilesConfineReadsWritesAndListings(t *testing.T) {
	folder := t.TempDir()
	outside := t.TempDir()
	put(t, filepath.Join(folder, "notes.txt"), "initial")
	secret := filepath.Join(outside, "secret.txt")
	put(t, secret, "outside")
	missing := filepath.Join(outside, "missing.txt")
	link(t, secret, filepath.Join(folder, "escape.txt"))
	link(t, missing, filepath.Join(folder, "dangling.txt"))
	link(t, "missing-inside.txt", filepath.Join(folder, "dangling-inside.txt"))
	link(t, outside, filepath.Join(folder, "escape-dir"))
	link(t, filepath.Join(folder, "notes.txt"), filepath.Join(folder, "inside.txt"))
	var out bytes.Buffer
	run := func(operation, path, text string) (string, error) {
		out.Reset()
		err := Run([]string{operation, folder, path}, strings.NewReader(text), &out)
		return out.String(), err
	}
	if got, err := run("read", "inside.txt", ""); err != nil || got != "initial" {
		t.Fatalf("in-scope link read = %q, %v", got, err)
	}
	for _, name := range []string{"notes.txt", "new.txt"} {
		if _, err := run("write", name, "ok"); err != nil {
			t.Fatal(err)
		}
		if got, err := run("read", name, ""); err != nil || got != "ok" {
			t.Fatalf("read after write = %q, %v", got, err)
		}
	}
	for _, name := range []string{"../secret.txt", "escape.txt", "escape-dir/new.txt", "dangling.txt", "dangling-inside.txt"} {
		if _, err := run("write", name, "blocked"); err == nil {
			t.Fatalf("wrote to %q", name)
		}
	}
	for _, path := range []string{missing, filepath.Join(folder, "missing-inside.txt"), filepath.Join(outside, "new.txt")} {
		if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("blocked target %q was created", path)
		}
	}
	if got, err := os.ReadFile(secret); err != nil || string(got) != "outside" {
		t.Fatalf("outside file = %q, %v", got, err)
	}
	for _, op := range []string{"read", "list"} {
		if _, err := run(op, "escape-dir", ""); err == nil {
			t.Fatalf("%s followed an escaping directory link", op)
		}
	}
	if _, err := run("read", "", ""); err == nil {
		t.Fatal("read accepted a directory")
	}
	data, err := run("list", "", "")
	if err != nil {
		t.Fatal(err)
	}
	var entries []entry
	if err := json.Unmarshal([]byte(data), &entries); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(entries, entry{Name: "escape.txt"}) || !slices.Contains(entries, entry{Name: "notes.txt", Size: 2}) {
		t.Fatalf("directory listing = %+v", entries)
	}
}

func TestDesktopFilesKeepsIOBoundToOpenedRoot(t *testing.T) {
	folder := filepath.Join(t.TempDir(), "approved")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(folder)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	moved := folder + "-moved"
	if err := os.Rename(folder, moved); err != nil {
		if runtime.GOOS == "windows" && errors.Is(err, fs.ErrPermission) {
			t.Skip("the open Windows directory handle prevents renaming")
		}
		t.Fatal(err)
	}
	outside := t.TempDir()
	link(t, outside, folder)
	if err := write(root, "held.txt", strings.NewReader("held")); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(filepath.Join(moved, "held.txt")); err != nil || string(got) != "held" {
		t.Fatalf("held file = %q, %v", got, err)
	}
	if _, err := os.Lstat(filepath.Join(outside, "held.txt")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("write used the replacement directory")
	}
}

func TestDesktopFilesRejectsOversizeIO(t *testing.T) {
	folder := t.TempDir()
	path := filepath.Join(folder, "file.txt")
	tooLarge := strings.Repeat("a", (5<<20)+1)
	put(t, path, "keep")
	if err := Run([]string{"write", folder, "file.txt"}, strings.NewReader(tooLarge), io.Discard); err == nil {
		t.Fatal("accepted an oversized write")
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "keep" {
		t.Fatalf("oversized write changed the file: %q, %v", got, err)
	}
	put(t, path, tooLarge)
	if err := Run([]string{"read", folder, "file.txt"}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("accepted an oversized read")
	}
}

func put(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func link(t *testing.T, target, path string) {
	t.Helper()
	if err := os.Symlink(target, path); err != nil {
		if runtime.GOOS == "windows" && errors.Is(err, fs.ErrPermission) {
			t.Skip("symlink creation requires Windows developer mode")
		}
		t.Fatal(err)
	}
}
