package localagent

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/gluonfield/jaz-harness/schema"
	"github.com/gluonfield/jaz-harness/store"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
)

type snapshot struct {
	Thread     schema.Thread
	Messages   []schema.Message
	Compaction *schema.CompactionCheckpoint `json:",omitempty"`
}

func (s *session) open(ctx context.Context, dir, id string) error {
	var state snapshot
	if id != "" {
		if !filepath.IsLocal(id) || filepath.Base(id) != id {
			return errors.New("invalid Jaz session")
		}
		data, err := os.ReadFile(filepath.Join(dir, id+".json"))
		if err != nil {
			return err
		}
		if json.Unmarshal(data, &state) != nil || state.Thread.ID != id {
			return errors.New("invalid Jaz session state")
		}
	}
	thread, err := s.CreateThread(ctx, state.Thread)
	if err != nil {
		return err
	}
	s.id = thread.ID
	if id == "" {
		return s.save(ctx, dir)
	}
	for _, msg := range state.Messages {
		if _, err := s.AppendMessage(ctx, s.id, msg); err != nil {
			return err
		}
	}
	if state.Compaction != nil {
		_, err = s.SaveCompaction(ctx, *state.Compaction)
	}
	return err
}

func (s *session) save(ctx context.Context, dir string) error {
	thread, err := s.GetThread(ctx, s.id)
	if err != nil {
		return err
	}
	messages, err := s.ListMessages(ctx, s.id, 0)
	if err != nil {
		return err
	}
	state := snapshot{Thread: thread, Messages: messages}
	checkpoint, ok, err := s.LatestCompaction(ctx, s.id)
	if err != nil {
		return err
	}
	if ok {
		state.Compaction = &checkpoint
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	return runtimefiles.WriteJSON(dir, s.id+".json", state)
}

type session struct {
	*store.MemoryStore
	id     string
	window int
	usage  map[string]int64
	notify func(context.Context, any) error
}
