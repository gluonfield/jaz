package protocol

import (
	"errors"
	"slices"
	"strconv"
	"time"
)

const BotThreadsPath = "/v1/bots/{bot}/threads"

type BotThreadPage struct {
	Threads   []BotThreadRow `json:"threads"`
	Questions []SessionEvent `json:"questions,omitempty"`
	More      bool           `json:"more,omitempty"`
}

type BotThreadRow struct {
	ID          string         `json:"id"`
	Title       string         `json:"title"`
	Description string         `json:"description,omitempty"`
	UpdatedAt   time.Time      `json:"updated_at"`
	Section     string         `json:"section"`
	Reviewing   bool           `json:"reviewing,omitempty"`
	Questions   []SessionEvent `json:"questions,omitempty"`
}

func BotHistoryLimit(raw string) (int, error) {
	if raw == "" {
		return 50, nil
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit < 1 {
		return 0, errors.New("limit must be a positive integer")
	}
	return limit, nil
}

// A task can span workers. Never guess which sibling a form belongs to.
func (p *ACPPermission) BindWorker(ids []string) error {
	if p.WorkerThreadID != "" && !slices.Contains(ids, p.WorkerThreadID) {
		return errors.New("worker_thread_id must belong to the task")
	}
	if len(ids) == 1 {
		p.WorkerThreadID = ids[0]
	}
	return nil
}
