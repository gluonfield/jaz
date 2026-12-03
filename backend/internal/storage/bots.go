package storage

import (
	"errors"
	"time"
)

var ErrBotNotFound = errors.New("bot not found")

// BotRecord is what a bot adds to its thread: the thread holds the name, agent
// and history; the record holds the prompt, avatar, pin position (1-based,
// 0 unpinned), group members and whether it is the user's main bot.
type BotRecord struct {
	ThreadID    string
	WorkspaceID string
	Kind        string
	Prompt      string
	Workspaces  []string // Legacy bot API metadata.
	Plugins     *[]string
	Shape       string
	Color       string
	Pinned      int
	Members     []string
	Main        bool
}

// ErrMainBot refuses archiving the user's main bot, which stays.
var ErrMainBot = errors.New("the main bot cannot be archived")

var ErrMembershipNotFound = errors.New("bot membership not found")

// BotMembership is a bot's place in a group: the thread it takes its group
// turns in, and the seq of the last group message shown to it there.
type BotMembership struct {
	GroupID  string
	BotID    string
	ThreadID string
	Seen     int64
}

const (
	CommitmentPending        = "pending"
	CommitmentInProgress     = "in_progress"
	CommitmentWaitingForUser = "waiting_for_user"
	CommitmentStopped        = "stopped"
	CommitmentDone           = "completed"
	CommitmentDropped        = "cancelled"
)

// ErrCommitmentNotOpen refuses a commitment that is closed or another bot's.
var ErrCommitmentNotOpen = errors.New("no such open task")

// ErrCommitmentWorking refuses closing a commitment while one of its threads
// works.
var ErrCommitmentWorking = errors.New("a thread serving it is still working")

// ErrCommitmentStaged refuses dropping a commitment that the answer of its
// bot's running turn delivers.
var ErrCommitmentStaged = errors.New("this turn's answer delivers it")

var ErrTaskStopped = errors.New("task is stopped; explicitly resume it with a justified message first")

// ErrNothingStalled refuses a wake when no unfinished task needs recovery.
var ErrNothingStalled = errors.New("nothing stalls")

// Commitment is something a bot owes beyond the turn it was asked in. It
// closes as done only with a delivery to its requester, or as dropped.
type Commitment struct {
	ID    int64
	BotID string
	// Requester is the thread its result goes to, where another bot asked;
	// empty for the user.
	Requester string
	Name      string
	Request   string
	// Note is the bot's next step while it is open, or why it was dropped.
	Note        string
	QuestionSeq int64
	Question    string
	OpeningSeq  int64
	ReplySeq    int64
	CheckAt     *time.Time
	DependsOn   []int64
	// Moving is set while one of its threads works on it, in a turn or in
	// the background.
	Moving  bool
	Blocked bool
	// Stalled means recovery has tried to resume it and no worker is active.
	Stalled  bool
	Status   string
	OpenedAt time.Time
	// OpenedTurn is when the bot turn that opened it began; zero when it was
	// opened outside a turn.
	OpenedTurn time.Time
	ClosedAt   time.Time
	// Threads are the threads the bot started for it, oldest first.
	Threads []CommitmentThread
}

func (c Commitment) IsOpen() bool {
	return c.Status == CommitmentPending || c.Status == CommitmentInProgress || c.Status == CommitmentWaitingForUser || c.Status == CommitmentStopped
}

// CommitmentThread is a thread serving a commitment and how far it has got:
// working, background (its turn ended while its agent runs a background
// task), finished, failed, idle or gone.
type CommitmentThread struct {
	ID          string
	ParentID    string
	Slug        string
	Title       string
	State       string
	Status      string
	UpdatedAt   time.Time
	CompletedAt time.Time
}
