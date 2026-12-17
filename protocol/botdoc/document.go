package botdoc

import (
	"encoding/json"
	"errors"
	"time"
)

const (
	Get      = "bot_document_get"
	Update   = "bot_document_update"
	MaxBytes = 256 << 10
)

type Kind string

const (
	Instructions Kind = "bots"
	Memory       Kind = "memory"
)

var Kinds = [...]Kind{Instructions, Memory}

func FromName(name string) (Kind, error) {
	switch name {
	case "BOTS.md", "instructions", "bots":
		return Instructions, nil
	case "MEMORY.md", "memory":
		return Memory, nil
	}
	return "", errors.New("unknown bot document")
}

func (k Kind) Label() string {
	if k == Memory {
		return "Memory"
	}
	return "Instructions"
}

// Filename is the stable identifier on /v1/bots/{bot}/files.
func (k Kind) Filename() string {
	if k == Memory {
		return "MEMORY.md"
	}
	return "BOTS.md"
}

type Document struct {
	Name      string    `json:"name"`
	Label     string    `json:"label"`
	Content   string    `json:"content"`
	Version   string    `json:"version"`
	UpdatedAt time.Time `json:"updated_at,omitzero"`
}

func (k Kind) Document(content, version string, updated time.Time) Document {
	return Document{Name: k.Filename(), Label: k.Label(), Content: content, Version: version, UpdatedAt: updated}
}

type Edit struct {
	Content string `json:"content"`
	Version string `json:"version"`
}

func Parse(tool string, raw json.RawMessage) (Kind, *Edit, error) {
	var args map[string]*string
	if err := json.Unmarshal(raw, &args); err != nil || args["kind"] == nil {
		return "", nil, errors.New("expected a bot document kind")
	}
	name := *args["kind"]
	if name != "instructions" && name != "memory" {
		return "", nil, errors.New("kind must be instructions or memory")
	}
	kind, _ := FromName(name)
	if tool == Get && len(args) == 1 {
		return kind, nil, nil
	}
	if tool != Update || len(args) != 3 || args["content"] == nil || args["version"] == nil {
		return "", nil, errors.New("provide only kind for reads and kind, content and version for updates")
	}
	return kind, &Edit{Content: *args["content"], Version: *args["version"]}, nil
}
