package atlas

import (
	"bufio"
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"

	"github.com/gluonfield/jaz/backend/internal/filelock"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
)

type event struct {
	Seq int64 `json:"seq"`
	Edit
}

type operation struct {
	seq  int64
	hash [32]byte
}

type topic struct {
	dir     string
	nodes   map[string]Node
	ops     map[string]operation
	cursors map[string]*activeCursor
}

// A topic's first committed edit fixes its position. Names never become paths.
type journal struct {
	offset int64
	names  []string
	topics map[string]*topic
}

func (a *journal) resolve(name string) string {
	if name == "" && len(a.names) > 0 {
		return a.names[0]
	}
	return name
}

func (a *Board) target(name string) *topic {
	if t := a.topics[name]; t != nil {
		return t
	}
	dir := filepath.Join(a.dir, "topics", strconv.Itoa(len(a.names)+1), "nodes")
	return &topic{
		dir:     dir,
		nodes:   map[string]Node{},
		ops:     map[string]operation{},
		cursors: map[string]*activeCursor{},
	}
}

func (a *journal) apply(t *topic, e event, line []byte) {
	if a.topics[e.Topic] == nil {
		a.topics[e.Topic] = t
		a.names = append(a.names, e.Topic)
	}
	t.ops[e.Op] = operation{e.Seq, sha256.Sum256(line)}
	a.offset += int64(len(line))
	for _, node := range e.Nodes {
		t.nodes[node.ID] = node.committed(e.Seq)
	}
}

// Only newline-terminated records commit. Node files are disposable projections
// of the journal, including tombstones so a late writer cannot reuse an ID.
func (a *Board) replay(file *os.File) error {
	if _, err := file.Seek(a.offset, io.SeekStart); err != nil {
		return err
	}
	reader := bufio.NewReader(file)
	changed := map[*topic]map[string]bool{}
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
		var e event
		if err := json.Unmarshal(line, &e); err != nil {
			return err
		}
		t := a.target(e.Topic)
		if e.Topic == "" || e.Seq != int64(len(t.ops))+1 || t.ops[e.Op].seq != 0 {
			return fmt.Errorf("invalid Atlas topic sequence at byte %d", a.offset)
		}
		if changed[t] == nil {
			changed[t] = map[string]bool{}
		}
		for _, n := range e.Nodes {
			if !keyPattern.MatchString(n.ID) || t.nodes[n.ID].Rev != n.Rev {
				return fmt.Errorf("invalid Atlas node revision at byte %d", a.offset)
			}
			changed[t][n.ID] = true
		}
		a.apply(t, e, line)
	}
	for t, ids := range changed {
		if err := validateTree(t.nodes); err != nil {
			return err
		}
		if err := os.MkdirAll(t.dir, 0o700); err != nil {
			return err
		}
		for id := range ids {
			node := t.nodes[id]
			name := id + ".json"
			data, _ := json.MarshalIndent(node, "", "  ")
			existing, _ := os.ReadFile(filepath.Join(t.dir, name))
			if !bytes.Equal(existing, data) {
				if err := runtimefiles.WriteJSON(t.dir, name, node); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (a *Board) sync(edit *Edit) error {
	log := filepath.Join(a.dir, "events.jsonl")
	if edit == nil && a.topics != nil {
		if info, err := os.Stat(log); err == nil && info.Size() == a.offset {
			return nil
		}
	}
	if a.topics == nil {
		if err := os.MkdirAll(a.dir, 0o700); err != nil {
			return err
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
	if a.topics == nil || info.Size() < a.offset {
		a.journal = journal{names: []string{}, topics: map[string]*topic{}}
	}
	if info.Size() != a.offset {
		if err := a.replay(file); err != nil {
			a.journal = journal{}
			return err
		}
	}
	if edit == nil {
		return nil
	}
	edit.Topic = cmp.Or(a.resolve(edit.Topic), "Overview")
	return a.append(file, *edit)
}

func (a *Board) append(file *os.File, edit Edit) error {
	t := a.target(edit.Topic)
	seq := int64(len(t.ops)) + 1
	prior, retry := t.ops[edit.Op]
	if retry {
		seq = prior.seq
	} else if err := validateEdit(t.nodes, edit); err != nil {
		return err
	}
	e := event{seq, edit}
	data, err := json.Marshal(e)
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
	if err := os.MkdirAll(t.dir, 0o700); err != nil {
		return err
	}
	if _, err := file.Write(line); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	for _, node := range edit.Nodes {
		if err := runtimefiles.WriteJSON(t.dir, node.ID+".json", node.committed(seq)); err != nil {
			return err
		}
	}
	a.apply(t, e, line)
	if edit.editor.running {
		for _, node := range edit.Nodes {
			if !node.Delete {
				edit.editor.position = position{Node: node.ID, X: 0.55, Y: 0.35}
				a.setCursor(t, edit.editor)
				break
			}
		}
	}
	return nil
}
