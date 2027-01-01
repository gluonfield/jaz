package skills

import (
	"bytes"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gluonfield/jaz/protocol/builtinskills"
)

func TestLoadScansJazSkillsOnly(t *testing.T) {
	root := t.TempDir()
	writeSkill(t, root, "alpha", "alpha", "Alpha tasks")
	writeSkill(t, root, ".system/beta", "beta", "Beta tasks")
	writeSkill(t, root, "duplicate", "alpha", "Duplicate")
	writeFile(t, filepath.Join(root, "skills", "bad", "SKILL.md"), "---\nname: bad\n---\nbody")
	writeFile(t, filepath.Join(root, "skills", "unnamed", "SKILL.md"), "---\ndescription: Missing name\n---\nbody")

	catalog, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if catalog.Root != filepath.Join(root, "skills") {
		t.Fatalf("root = %q", catalog.Root)
	}
	if len(catalog.Skills) != 1 {
		t.Fatalf("skills = %#v", catalog.Skills)
	}
	got := map[string]string{}
	for _, skill := range catalog.Skills {
		got[skill.Name] = skill.Description
	}
	if got["alpha"] != "Alpha tasks" {
		t.Fatalf("unexpected skills: %#v", catalog.Skills)
	}
	prompt := catalog.Prompt()
	for _, want := range []string{"<available_skills>", "<name>alpha</name>", "SKILL.md"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt missing %q:\n%s", want, prompt)
		}
	}
	if strings.Contains(prompt, "<name>beta</name>") {
		t.Fatalf("prompt includes hidden skill:\n%s", prompt)
	}
}

func TestLoadMissingRootIsEmptyCatalog(t *testing.T) {
	root := t.TempDir()
	catalog, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if catalog.Root != filepath.Join(root, "skills") || len(catalog.Skills) != 0 || catalog.Prompt() != "" {
		t.Fatalf("unexpected catalog %#v", catalog)
	}
}

func TestLoadForWorkspaceMergesLocalSkillDirs(t *testing.T) {
	root := t.TempDir()
	workspace := t.TempDir()
	writeSkill(t, root, "alpha", "alpha", "Global alpha")
	writeSkill(t, root, "global", "global", "Global only")
	writeWorkspaceSkill(t, workspace, ".claude", "local", "local", "Claude local")
	writeWorkspaceSkill(t, workspace, ".codex", "alpha", "alpha", "Codex override")
	writeWorkspaceSkill(t, workspace, ".agents", "agent", "agent", "Agent local")
	writeWorkspaceSkill(t, workspace, ".jaz", "local", "local", "Jaz override")

	catalog, err := LoadForWorkspace(root, workspace)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]Skill{}
	for _, skill := range catalog.Skills {
		got[skill.Name] = skill
	}
	for name, description := range map[string]string{
		"alpha":  "Codex override",
		"global": "Global only",
		"local":  "Jaz override",
		"agent":  "Agent local",
	} {
		if got[name].Description != description {
			t.Fatalf("%s = %#v, want %q; catalog = %#v", name, got[name], description, catalog.Skills)
		}
	}
	if !strings.HasPrefix(got["local"].Path, filepath.Join(workspace, ".jaz", "skills")) {
		t.Fatalf("local skill path = %q", got["local"].Path)
	}
}

func TestLoadFilteredSkipsDisabledPluginSkills(t *testing.T) {
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "plugins", "alpha", "plugin.json"), `{"name":"alpha","description":"Alpha"}`)
	writeFile(t, filepath.Join(root, "plugins", "alpha", "skills", "one", "SKILL.md"), "---\nname: one\ndescription: One\n---\nbody")
	writeFile(t, filepath.Join(root, "plugins", "beta", "skills", "two", "SKILL.md"), "---\nname: two\ndescription: Two\n---\nbody")

	catalog, err := LoadFiltered(root, func(name string) bool { return name == "beta" })
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog.Skills) != 1 || catalog.Skills[0].Name != "beta:two" {
		t.Fatalf("filtered skills = %#v", catalog.Skills)
	}
}

func writeSkill(t *testing.T, root, dir, name, description string) {
	t.Helper()
	writeFile(t, filepath.Join(root, "skills", dir, "SKILL.md"), "---\nname: "+name+"\ndescription: "+description+"\n---\nbody")
}

func writeWorkspaceSkill(t *testing.T, workspace, owner, dir, name, description string) {
	t.Helper()
	writeFile(t, filepath.Join(workspace, owner, "skills", dir, "SKILL.md"), "---\nname: "+name+"\ndescription: "+description+"\n---\nbody")
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestBuiltinSkills(t *testing.T) {
	root := t.TempDir()
	workspace := t.TempDir()
	load := func() map[string]Skill {
		t.Helper()
		catalog, err := LoadForWorkspace(root, workspace)
		if err != nil {
			t.Fatal(err)
		}
		byName := make(map[string]Skill)
		prompt := catalog.Prompt()
		for _, sk := range catalog.Skills {
			if _, found := byName[sk.Name]; found || !strings.Contains(prompt, sk.Path) {
				t.Fatalf("duplicate or inaccessible skill %q at %s", sk.Name, sk.Path)
			}
			byName[sk.Name] = sk
		}
		wantNames := []string{"anatomy", "impeccable", "make-interfaces-feel-better", "pptx", "web-artifacts-builder"}
		if got := slices.Sorted(maps.Keys(byName)); !slices.Equal(got, wantNames) {
			t.Fatalf("skill names = %q, want %q", got, wantNames)
		}
		return byName
	}
	anatomy := load()["anatomy"]
	dir := filepath.Dir(filepath.Dir(anatomy.Path))
	if err := fs.WalkDir(builtinskills.Files, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		want, err := fs.ReadFile(builtinskills.Files, path)
		if err != nil {
			return err
		}
		if got, err := os.ReadFile(filepath.Join(dir, path)); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("resource %s not installed: %v", path, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	resource := filepath.Join(dir, "anatomy", "kit", "iso-kit.mjs")
	want, _ := fs.ReadFile(builtinskills.Files, "anatomy/kit/iso-kit.mjs")
	if err := os.WriteFile(resource, want[:len(want)/2], 0o600); err != nil {
		t.Fatal(err)
	}
	if load()["anatomy"].Path != anatomy.Path {
		t.Fatal("unstable skill path")
	}
	if got, err := os.ReadFile(resource); err != nil || !bytes.Equal(got, want) {
		t.Fatalf("truncated resource was not repaired: %v", err)
	}
	writeSkill(t, root, "pptx", "pptx", "Personal workflow")
	if load()["pptx"].Description != "Personal workflow" {
		t.Fatal("built-in shadowed personal skill")
	}
	writeWorkspaceSkill(t, workspace, ".jaz", "pptx", "pptx", "Custom workflow")
	if load()["pptx"].Description != "Custom workflow" {
		t.Fatal("built-in shadowed workspace skill")
	}
}

func TestBuiltinUpgradeKeepsPreviousVersion(t *testing.T) {
	base := t.TempDir()
	version := func(body string) string {
		t.Helper()
		dir, err := installBuiltins(base, fstest.MapFS{"SKILL.md": {Data: []byte("---\nname: demo\ndescription: Demo\n---\n" + body)}})
		if err != nil {
			t.Fatal(err)
		}
		return dir
	}
	previous := version("v1")
	if version("v2") == previous {
		t.Fatal("upgrade reused the running version's folder")
	}
	if data, err := os.ReadFile(filepath.Join(previous, "SKILL.md")); err != nil || !strings.HasSuffix(string(data), "v1") {
		t.Fatalf("upgrade changed the running version: %q %v", data, err)
	}
}

func TestHarnessReadsDistinctPackagesAndReferences(t *testing.T) {
	root := t.TempDir()
	writeSkill(t, root, "anatomy", "anatomy", "Local override")
	for _, plugin := range []string{"active", "disabled"} {
		dir := filepath.Join(root, "plugins", plugin, "skills", "anatomy")
		writeFile(t, filepath.Join(dir, "SKILL.md"), "---\nname: anatomy\ndescription: Plugin\n---\nPlugin instructions")
		writeFile(t, filepath.Join(dir, "references", "guide.md"), "Reference")
	}
	catalog, err := LoadForWorkspaceFiltered(root, "", func(name string) bool { return name == "active" })
	if err != nil {
		t.Fatal(err)
	}
	h, err := catalog.Harness()
	if err != nil {
		t.Fatal(err)
	}
	for uri, part := range map[string]string{
		"anatomy": "Local override", "skill://builtin/anatomy": "isometric",
		"active:anatomy": "Plugin instructions", "skill://active/anatomy/references/guide.md": "Reference",
	} {
		text, err := h.Read(t.Context(), uri)
		if err != nil || !strings.Contains(text, part) {
			t.Errorf("missing %s: %v", uri, err)
		}
	}
	if _, err := h.Read(t.Context(), "skill://disabled/anatomy"); err == nil {
		t.Fatal("read disabled plugin")
	}
}
