package skills

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/gluonfield/jaz/protocol/builtinskills"
)

func builtinSkills(root string) ([]Skill, error) {
	dir, err := installBuiltins(filepath.Join(root, "cache", "builtin-skills"), builtinskills.Files)
	if err != nil {
		return nil, err
	}
	return LoadDir(dir)
}

// Each version gets its own folder, so running agents retain their original paths across upgrades.
func installBuiltins(base string, files fs.FS) (string, error) {
	contents := map[string][]byte{}
	sum := sha256.New()
	err := fs.WalkDir(files, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := fs.ReadFile(files, path)
		if err != nil {
			return err
		}
		contents[path] = data
		fmt.Fprintf(sum, "%s\x00%d\x00", path, len(data))
		sum.Write(data)
		return nil
	})
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, fmt.Sprintf("%x", sum.Sum(nil)[:12]))
	for path, data := range contents {
		if err := cacheResource(filepath.Join(dir, filepath.FromSlash(path)), data); err != nil {
			return "", err
		}
	}
	return dir, nil
}

// Repair incomplete cache entries without exposing partial writes to other turns.
func cacheResource(path string, content []byte) error {
	if data, err := os.ReadFile(path); err == nil && bytes.Equal(data, content) {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".install-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(content); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
