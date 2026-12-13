package manifest

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	shared "github.com/gluonfield/jaz/protocol/manifest"
)

func Read(dir string) (Manifest, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Manifest{}, err
	}
	defer root.Close()
	plugin, err := shared.Read(root.FS(), filepath.Base(dir))
	return validate(plugin, err)
}

func ReadClaude(dir string) (Manifest, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Manifest{}, err
	}
	defer root.Close()
	data, err := root.ReadFile(".claude-plugin/plugin.json")
	if errors.Is(err, fs.ErrNotExist) {
		return Manifest{Name: filepath.Base(dir)}, nil
	}
	if err != nil {
		return Manifest{}, err
	}
	plugin, err := validate(shared.Decode(data, ".claude-plugin/plugin.json", filepath.Base(dir)))
	if err == nil && !SafeName(plugin.Name) {
		err = errors.New("invalid Claude plugin name")
	}
	return plugin, err
}

func validate(plugin Manifest, err error) (Manifest, error) {
	if err != nil {
		return Manifest{}, err
	}
	switch plugin.MCPAuth {
	case "", MCPAuthPublic, MCPAuthAPIKey:
		return plugin, nil
	default:
		return Manifest{}, fmt.Errorf("unsupported MCP authentication %q", plugin.MCPAuth)
	}
}
