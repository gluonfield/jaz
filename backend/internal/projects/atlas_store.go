package projects

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"

	"github.com/gluonfield/jaz/backend/internal/filelock"
)

type atlasEvent struct {
	Seq int64 `json:"seq"`
	AtlasEdit
}

type atlasOperation struct {
	seq  int64
	hash [32]byte
}

type atlasIndex struct {
	offset int64
	nodes  map[string]AtlasNode
	ops    map[string]atlasOperation
}

func (a *atlasIndex) apply(event atlasEvent, line []byte) {
	a.ops[event.Op] = atlasOperation{event.Seq, sha256.Sum256(line)}
	a.offset += int64(len(line))
	for _, node := range event.Nodes {
		node.Rev = event.Seq
		node.Metric = slices.Clone(node.Metric)
		a.nodes[node.ID] = node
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
		a.apply(event, line)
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

func (a *projectAtlas) sync(edit *AtlasEdit) error {
	log := filepath.Join(a.dir, "events.jsonl")
	if edit == nil && a.ops != nil {
		if info, err := os.Stat(log); err == nil && info.Size() == a.offset {
			return nil
		}
	}
	unlock, err := filelock.Lock(filepath.Join(a.dir, "writer.lock"))
	if err != nil {
		return err
	}
	defer unlock()
	file, err := os.OpenFile(log, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if a.ops == nil || info.Size() < a.offset {
		a.atlasIndex = atlasIndex{nodes: map[string]AtlasNode{}, ops: map[string]atlasOperation{}}
	}
	dir := filepath.Join(a.dir, "nodes")
	if info.Size() != a.offset {
		if err := a.replay(file, dir); err != nil {
			a.atlasIndex = atlasIndex{}
			return err
		}
	}
	if edit == nil {
		return nil
	}
	return a.append(file, dir, *edit)
}

func (a *atlasIndex) append(file *os.File, dir string, edit AtlasEdit) error {
	seq := int64(len(a.ops)) + 1
	prior, retry := a.ops[edit.Op]
	if retry {
		seq = prior.seq
	} else if err := validateEdit(a.nodes, edit); err != nil {
		return err
	}
	event := atlasEvent{seq, edit}
	data, err := json.Marshal(event)
	if err != nil {
		return err
	}
	line := append(data, '\n')
	if retry {
		if prior.hash != sha256.Sum256(line) {
			return errors.New("operation ID already used for another edit")
		}
		return nil
	}
	if _, err := file.Write(line); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	for _, node := range edit.Nodes {
		node.Rev = seq
		if err := writeJSON(dir, node.ID+".json", node); err != nil {
			return err
		}
	}
	a.apply(event, line)
	return nil
}
