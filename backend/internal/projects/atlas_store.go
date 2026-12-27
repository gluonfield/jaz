package projects

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/filelock"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

type AtlasView struct {
	Seq     int64         `json:"seq"`
	Root    string        `json:"root,omitempty"`
	Nodes   []AtlasNode   `json:"nodes"`
	Cursors []AtlasCursor `json:"cursors,omitempty"`
}

type atlasEvent struct {
	Seq int64 `json:"seq"`
	AtlasEdit
}

type atlasOperation struct {
	seq  int64
	hash [32]byte
}

type atlasIndex struct {
	offset  int64
	nodes   map[string]AtlasNode
	ops     map[string]atlasOperation
	cursors map[string]AtlasCursor
}

func (a *atlasIndex) apply(event atlasEvent) {
	data, _ := json.Marshal(event.AtlasEdit)
	a.ops[event.Op] = atlasOperation{event.Seq, sha256.Sum256(data)}
	for _, node := range event.Nodes {
		node.Rev = event.Seq
		a.nodes[node.ID] = node
		if node.Delete {
			for id, c := range a.cursors {
				if c.Node == node.ID {
					c.timer.Stop()
					delete(a.cursors, id)
				}
			}
		}
	}
}

// Only newline-terminated records commit. Node files are disposable projections
// of the journal, including tombstones so a late writer cannot reuse an ID.
func (a *atlasIndex) replay(file *os.File, dir string) error {
	if _, err := file.Seek(a.offset, io.SeekStart); err != nil {
		return err
	}
	reader := bufio.NewReader(file)
	changed := map[string]bool{}
	for {
		line, err := reader.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			if len(line) > 0 {
				if err := file.Truncate(a.offset); err != nil {
					return err
				}
			}
			break
		}
		if err != nil {
			return err
		}
		var event atlasEvent
		if err := json.Unmarshal(line, &event); err != nil {
			return err
		}
		if event.Seq != int64(len(a.ops))+1 || a.ops[event.Op].seq != 0 {
			return fmt.Errorf("invalid Atlas sequence at byte %d", a.offset)
		}
		for _, n := range event.Nodes {
			if !atlasKey.MatchString(n.ID) || a.nodes[n.ID].Rev != n.Rev {
				return fmt.Errorf("invalid Atlas node revision at byte %d", a.offset)
			}
			changed[n.ID] = true
		}
		a.apply(event)
		a.offset += int64(len(line))
	}
	if len(changed) == 0 {
		return nil
	}
	if err := validateTree(a.nodes); err != nil {
		return err
	}
	for id := range changed {
		node := a.nodes[id]
		name := id + ".json"
		data, _ := json.MarshalIndent(node, "", "  ")
		existing, _ := os.ReadFile(filepath.Join(dir, name))
		if !bytes.Equal(existing, data) {
			if err := writeJSON(dir, name, node); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) atlasIndex(id string, edit *AtlasEdit) (*atlasIndex, error) {
	dir, err := s.Dir(id)
	if err != nil {
		return nil, err
	}
	root := filepath.Join(dir, "atlas")
	nodes := filepath.Join(root, "nodes")
	log := filepath.Join(root, "events.jsonl")
	a := s.atlases[id]
	if a != nil && edit == nil {
		if info, err := os.Stat(log); err == nil && info.Size() == a.offset {
			return a, nil
		}
	}
	if err := os.MkdirAll(nodes, 0o700); err != nil {
		return nil, err
	}
	unlock, err := filelock.Lock(filepath.Join(root, "writer.lock"))
	if err != nil {
		return nil, err
	}
	defer unlock()
	file, err := os.OpenFile(log, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if a == nil {
		a = &atlasIndex{nodes: map[string]AtlasNode{}, ops: map[string]atlasOperation{}, cursors: map[string]AtlasCursor{}}
	}
	if err := a.replay(file, nodes); err != nil {
		delete(s.atlases, id)
		return nil, err
	}
	s.atlases[id] = a
	if edit == nil {
		return a, nil
	}
	data, err := json.Marshal(edit)
	if err != nil {
		return nil, err
	}
	if op, ok := a.ops[edit.Op]; ok {
		if op.hash != sha256.Sum256(data) {
			return nil, errors.New("operation ID already used for another edit")
		}
		return a, nil
	}
	if err := validateEdit(a.nodes, *edit); err != nil {
		return nil, err
	}
	event := atlasEvent{int64(len(a.ops)) + 1, *edit}
	if err := json.NewEncoder(file).Encode(event); err != nil {
		return nil, err
	}
	if err := file.Sync(); err != nil {
		return nil, err
	}
	if err := a.replay(file, nodes); err != nil {
		delete(s.atlases, id)
		return nil, err
	}
	s.atlasChanged(id)
	return a, nil
}

func (s *Service) Atlas(id string, after int64) (AtlasView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.atlasIndex(id, nil)
	if err != nil {
		return AtlasView{}, err
	}
	view := AtlasView{Seq: int64(len(a.ops)), Nodes: []AtlasNode{}}
	if after < 0 || after > view.Seq {
		return AtlasView{}, errors.New("invalid Atlas sequence")
	}
	if after == 0 {
		view.Root = filepath.ToSlash(filepath.Join(s.root, id, FilesSubdir))
	}
	if after < view.Seq {
		for _, n := range a.nodes {
			if n.Rev > after && !(after == 0 && n.Delete) {
				n.Metric = slices.Clone(n.Metric)
				view.Nodes = append(view.Nodes, n)
			}
		}
		slices.SortFunc(view.Nodes, func(a, b AtlasNode) int { return strings.Compare(a.ID, b.ID) })
	}
	for _, c := range a.cursors {
		view.Cursors = append(view.Cursors, c)
	}
	return view, nil
}

func (s *Service) UpdateAtlas(id string, edit AtlasEdit) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.atlasIndex(id, &edit)
	if err != nil {
		return 0, err
	}
	return a.ops[edit.Op].seq, nil
}

func (s *Service) WatchAtlas(ctx context.Context, id string) <-chan sessionevents.Event {
	return s.events.Watch(ctx, id, "atlas", sessionevents.TypeProject)
}

func (s *Service) atlasChanged(id string) {
	s.events.Publish(sessionevents.Event{SessionID: id, Type: "atlas"})
}
