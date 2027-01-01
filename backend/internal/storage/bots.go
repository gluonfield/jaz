package storage

import (
	"errors"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/protocol/botcommitment"
)

type TaskQuestionStore interface {
	AskCommitment(Commitment, sessionevents.Event) (sessionevents.Event, error)
}

var ErrBotNotFound = errors.New("bot not found")

// BotRecord is what a bot adds to its thread: the thread holds the name, agent
// and history; the record holds the avatar, pin position (1-based,
// 0 unpinned), group members and whether it is the user's main bot.
type BotRecord struct {
	ThreadID    string
	WorkspaceID string
	Kind        string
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
	CommitmentPending        = botcommitment.Pending
	CommitmentInProgress     = botcommitment.InProgress
	CommitmentWaitingForUser = botcommitment.WaitingForUser
	CommitmentStopped        = botcommitment.Stopped
	CommitmentDone           = botcommitment.Completed
	CommitmentDropped        = botcommitment.Cancelled
)

// ErrCommitmentNotOpen refuses a commitment that is closed or another bot's.
var ErrCommitmentNotOpen = botcommitment.ErrNotOpen

// ErrCommitmentWorking refuses closing a commitment while one of its threads
// works.
var ErrCommitmentWorking = botcommitment.ErrWorking

// ErrCommitmentStaged refuses dropping a commitment that the answer of its
// bot's running turn delivers.
var ErrCommitmentStaged = botcommitment.ErrStaged

var ErrTaskStopped = botcommitment.ErrStopped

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
	return botcommitment.IsOpen(c.Status)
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
