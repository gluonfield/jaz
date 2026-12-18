package skills

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"

	"github.com/gluonfield/jaz/protocol/pptx"
)

// Running agents retain their original paths across upgrades.
var pptxVersion = sha256.Sum256([]byte(pptx.Instructions + "\x00" + pptx.Helper))

func builtinSkills(root string) ([]Skill, error) {
	dir := filepath.Join(root, "cache", "builtin-skills", fmt.Sprintf("pptx-%x", pptxVersion[:12]))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	for name, content := range map[string]string{"jaz_pptx.py": pptx.Helper, "SKILL.md": pptx.Instructions} {
		if err := cacheResource(dir, name, content); err != nil {
			return nil, err
		}
	}
	skill, ok := readSkill(filepath.Join(dir, "SKILL.md"))
	if !ok {
		return nil, fmt.Errorf("invalid built-in skill in %s", dir)
	}
	return []Skill{skill}, nil
}

// Repair incomplete cache entries without exposing partial writes to other turns.
func cacheResource(dir, name, content string) error {
	path := filepath.Join(dir, name)
	if data, err := os.ReadFile(path); err == nil && string(data) == content {
		return nil
	}
	tmp, err := os.CreateTemp(dir, ".install-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.WriteString(content); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
