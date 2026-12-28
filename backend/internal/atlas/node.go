package atlas

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"math"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/visualize"
)

type Node struct {
	ID          string    `json:"id"`
	Rev         int64     `json:"rev"`
	Parent      string    `json:"parent,omitempty"`
	Order       int       `json:"order,omitempty"`
	Title       string    `json:"title,omitempty"`
	Description string    `json:"description,omitempty"`
	Label       string    `json:"label,omitempty"`
	File        string    `json:"file,omitempty"`
	Icon        string    `json:"icon,omitempty"`
	Image       string    `json:"image,omitempty"`
	HTML        string    `json:"html,omitempty"`
	Metric      []Reading `json:"metric,omitempty"`
	Delete      bool      `json:"delete,omitempty"`
}

func (n Node) committed(seq int64) Node {
	if n.Delete {
		return Node{ID: n.ID, Rev: seq, Delete: true}
	}
	n.Rev = seq
	n.Metric = slices.Clone(n.Metric)
	return n
}

type Reading struct {
	Date  string  `json:"date"`
	Value float64 `json:"value"`
}

type Edit struct {
	Topic  string `json:"topic,omitempty"`
	Op     string `json:"op"`
	Nodes  []Node `json:"nodes"`
	editor Cursor
}

var keyPattern = regexp.MustCompile("^[a-zA-Z0-9_-]{1,96}$")

func validateEdit(current map[string]Node, edit Edit) error {
	if !keyPattern.MatchString(edit.Op) || len(edit.Nodes) == 0 {
		return errors.New("provide an operation ID and at least one node")
	}
	next := maps.Clone(current)
	seen := map[string]bool{}
	for _, n := range edit.Nodes {
		if !keyPattern.MatchString(n.ID) || !filepath.IsLocal(n.ID+".json") || seen[n.ID] {
			return fmt.Errorf("invalid or duplicate node ID %q", n.ID)
		}
		seen[n.ID] = true
		prev := current[n.ID]
		if prev.Delete || prev.Rev != n.Rev || n.Delete && n.Rev == 0 {
			return fmt.Errorf("revision conflict on %s, read Atlas again", n.ID)
		}
		next[n.ID] = n
	}
	return validateTree(next)
}

func validateTree(next map[string]Node) error {
	done := map[string]bool{"": true}
	names := make(map[string]string, len(next))
	for id, node := range next {
		name := strings.ToLower(id)
		if other := names[name]; other != "" {
			return fmt.Errorf("node IDs %q and %q differ only in case", id, other)
		}
		names[name] = id
		if node.Delete {
			continue
		}
		if err := validateNode(node); err != nil {
			return fmt.Errorf("%s: %w", id, err)
		}
		if done[id] {
			continue
		}
		path := map[string]bool{}
		for !done[id] {
			if path[id] {
				return fmt.Errorf("cycle at %s", id)
			}
			path[id] = true
			id = next[id].Parent
			if id != "" {
				parent, ok := next[id]
				if !ok || parent.Delete || parent.File != "" || parent.HTML != "" {
					return fmt.Errorf("missing parent or parent has a file or widget %s", id)
				}
			}
		}
		maps.Copy(done, path)
	}
	return nil
}

func validateNode(n Node) error {
	if strings.TrimSpace(n.Title) == "" {
		return errors.New("title is required")
	}
	if n.HTML != "" {
		if n.File != "" || n.Image != "" {
			return errors.New("choose an inline widget or a linked file or image")
		}
		if err := visualize.ValidateWidgetHTML(n.HTML); err != nil {
			return err
		}
	}
	for _, path := range []string{n.File, n.Image} {
		if path != "" && (path == "." || !fs.ValidPath(path) || strings.ContainsAny(path, ":\\\x00") || path != strings.TrimSpace(path)) {
			return errors.New("expected a relative Atlas link")
		}
	}
	var last string
	for _, r := range n.Metric {
		_, err := time.Parse(time.DateOnly, r.Date)
		if err != nil || r.Date <= last || math.IsInf(r.Value, 0) || math.IsNaN(r.Value) {
			return errors.New("use finite metric readings with increasing YYYY-MM-DD dates")
		}
		last = r.Date
	}
	return nil
}
