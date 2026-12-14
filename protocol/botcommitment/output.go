package botcommitment

import "time"

type Result struct {
	ID int64 `json:"id"`
}

type List struct {
	Tasks []Task `json:"tasks"`
}

type Task struct {
	ID      int64  `json:"id"`
	Name    string `json:"name,omitempty"`
	Request string `json:"request"`
	// For names the bot it is owed to; empty for the user.
	For         string     `json:"for,omitempty"`
	Next        string     `json:"next,omitempty"`
	Status      string     `json:"status"`
	CheckAt     *time.Time `json:"check_at,omitempty"`
	ReplySeq    int64      `json:"reply_seq,omitempty"`
	QuestionSeq int64      `json:"question_seq,omitempty"`
	Question    string     `json:"question,omitempty"`
	OpeningSeq  int64      `json:"opening_seq,omitempty"`
	DependsOn   []int64    `json:"depends_on,omitempty"`
	Blocked     bool       `json:"blocked,omitempty"`
	Moving      bool       `json:"moving,omitempty"`
	Stalled     bool       `json:"stalled,omitempty"`
	OpenedAt    time.Time  `json:"opened_at"`
	Threads     []Worker   `json:"threads,omitempty"`
}

// Worker is a thread serving a commitment and how far it has got:
// working, background, finished, failed, idle or gone.
type Worker struct {
	ID       string `json:"id"`
	ParentID string `json:"parent_id,omitempty"`
	Title    string `json:"title"`
	State    string `json:"state"`
	Result   string `json:"result,omitempty"`
}
