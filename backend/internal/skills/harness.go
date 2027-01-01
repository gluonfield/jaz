package skills

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	harness "github.com/gluonfield/jaz-harness/skills"
)

func (c Catalog) Harness() (*harness.Catalog, error) {
	out := harness.NewCatalog()
	entries := slices.Clone(c.Skills)
	for _, builtin := range c.bundled {
		if !slices.ContainsFunc(c.Skills, func(current Skill) bool { return current.Path == builtin.Path }) {
			builtin.Name = "builtin:" + builtin.Name
			entries = append(entries, builtin)
		}
	}
	for _, entry := range entries {
		uri := "skill://local/" + entry.Name
		if slices.ContainsFunc(c.bundled, func(s Skill) bool { return s.Path == entry.Path }) {
			uri = "skill://builtin/" + strings.TrimPrefix(entry.Name, "builtin:")
		} else if entry.Plugin != "" {
			uri = "skill://" + entry.Plugin + "/" + strings.TrimPrefix(entry.Name, entry.Plugin+":")
		}
		resources, err := skillResources(filepath.Dir(entry.Path), uri)
		if err != nil {
			return nil, err
		}
		out.Register(&harness.Skill{Name: entry.Name, Description: entry.Description, URI: uri,
			MainResource: uri + "/SKILL.md", Source: harness.SourceLocal, PluginID: entry.Plugin, PromptVisible: true, Resources: resources})
	}
	return out, nil
}

func skillResources(dir, uri string) (map[string]string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	resources := map[string]string{}
	err = fs.WalkDir(root.FS(), ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if path != "." && shouldSkipDir(d.Name()) {
				return fs.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		switch strings.ToLower(filepath.Ext(path)) {
		case ".md", ".markdown", ".txt", ".mdx", ".rst":
		default:
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if info.Size() > 4<<20 && path != "SKILL.md" {
			return nil
		}
		data, err := fs.ReadFile(root.FS(), path)
		if err != nil {
			return err
		}
		if utf8.Valid(data) {
			resources[uri+"/"+path] = string(data)
		}
		return nil
	})
	return resources, err
}
