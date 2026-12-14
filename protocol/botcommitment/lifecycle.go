package botcommitment

import (
	"cmp"
	"errors"
	"fmt"
	"time"
)

const (
	Pending        = "pending"
	InProgress     = "in_progress"
	WaitingForUser = "waiting_for_user"
	Stopped        = "stopped"
	Completed      = "completed"
	Cancelled      = "cancelled"
)

var (
	ErrNotOpen          = errors.New("no such open task. Use bot_task_list to find an unfinished task ID")
	ErrWorking          = errors.New("a thread serving this task is still working. Wait for its result or stop it with stop_thread")
	ErrStaged           = errors.New("this turn's answer delivers it")
	ErrStopped          = errors.New("task is stopped; explicitly resume it with a justified message first")
	errQuestionRequired = errors.New("waiting_for_user requires a delivered question")
	errWaitingCheck     = errors.New("check_at is for active tasks; waiting_for_user waits for the user's answer")
)

// State holds the persisted lifecycle and retry state. Times are Unix milliseconds, with zero meaning unset.
type State struct {
	Status      string
	QuestionSeq int64
	ReplySeq    int64
	CheckAtMS   int64
	Retry       Retry
}

type Retry struct {
	Progress string
	Attempts int64
	AtMS     int64
}

func active(status string) bool {
	return status == Pending || status == InProgress
}

func editable(status string) bool {
	return active(status) || status == WaitingForUser
}

func scheduledWhileWaiting(status string, checkAt *time.Time) bool {
	return status == WaitingForUser && checkAt != nil && !checkAt.IsZero()
}

func IsOpen(status string) bool {
	return editable(status) || status == Stopped
}

type Change struct {
	ID               int64      `json:"id"`
	Name             string     `json:"name"`
	Request          string     `json:"request"`
	Next             string     `json:"next"`
	Status           string     `json:"status"`
	Message          string     `json:"message"`
	DependsOn        []int64    `json:"depends_on"`
	AnsweredQuestion int64      `json:"answered_question"`
	CheckAt          *time.Time `json:"-"`
}

type Action uint8

const (
	Create Action = iota + 1
	Edit
	Ask
	Transition
	Complete
	Cancel
)

func (s State) Plan(change Change) (Action, error) {
	if change.ID == 0 {
		if change.Request == "" {
			return 0, errors.New("request is required to create a task")
		}
		return Create, nil
	}
	if !IsOpen(s.Status) {
		return 0, ErrNotOpen
	}
	status := cmp.Or(change.Status, s.Status)
	messageOnly := change.Message != "" && change.Name == "" && change.Request == "" && change.Next == "" &&
		change.AnsweredQuestion == 0 && len(change.DependsOn) == 0 &&
		(change.CheckAt == nil || change.CheckAt.IsZero())
	switch {
	case status == Stopped || s.Status == Stopped && status != Cancelled:
		if !messageOnly || s.Status == Stopped && status != Pending {
			return 0, errors.New("stopping requires status stopped and an explanation; resuming requires status pending and a justified message only")
		}
		return Transition, nil
	case status == Completed || status == Cancelled:
		if !messageOnly {
			return 0, errors.New("to complete or cancel, send id, status and message only. Omit edits and include a nonempty result or reason")
		}
		if status == Completed {
			return Complete, nil
		}
		return Cancel, nil
	case !editable(status):
		return 0, fmt.Errorf("invalid task status %q", status)
	case s.Status == WaitingForUser && status != WaitingForUser && !s.answered(change.AnsweredQuestion):
		return 0, errors.New("resuming requires answered_question matching the current question and a new user reply")
	case scheduledWhileWaiting(status, change.CheckAt):
		return 0, errWaitingCheck
	case status == WaitingForUser && change.Message != "":
		return Ask, nil
	case change.Message != "":
		return 0, errors.New("message is used with waiting_for_user, completed or cancelled")
	default:
		return Edit, nil
	}
}

func (s State) answered(seq int64) bool {
	return s.QuestionSeq == seq && s.ReplySeq > 0
}

// Edit revalidates the intended update against the current stored state.
func (s State) Edit(status string, questionSeq int64, checkAt *time.Time) (State, error) {
	nextStatus := cmp.Or(status, s.Status)
	switch {
	case status == Stopped:
		return State{}, ErrStopped
	case status != "" && !editable(status):
		return State{}, fmt.Errorf("invalid open task status %q", status)
	case status == WaitingForUser && questionSeq <= 0:
		return State{}, errQuestionRequired
	case !editable(s.Status):
		return State{}, ErrNotOpen
	case status == WaitingForUser && (s.Status != WaitingForUser || questionSeq != s.QuestionSeq):
		return State{}, ErrNotOpen
	case active(status) && s.Status == WaitingForUser && !s.answered(questionSeq):
		return State{}, ErrNotOpen
	case scheduledWhileWaiting(nextStatus, checkAt):
		return State{}, errWaitingCheck
	}
	if active(status) {
		if s.Status == WaitingForUser {
			s.Retry.AtMS = 0
			s.Retry.Attempts = 0
		}
		s.QuestionSeq = 0
		s.ReplySeq = 0
	}
	switch {
	case checkAt != nil && !checkAt.IsZero():
		s.CheckAtMS = checkAt.UnixMilli()
	case checkAt != nil || s.Status == WaitingForUser:
		s.CheckAtMS = 0
	}
	s.Status = nextStatus
	return s, nil
}

func (s State) Ask(deliveredSeq int64) (State, error) {
	if deliveredSeq <= 0 {
		return State{}, errQuestionRequired
	}
	if !editable(s.Status) {
		return State{}, ErrNotOpen
	}
	s.Status = WaitingForUser
	s.QuestionSeq = deliveredSeq
	s.ReplySeq = 0
	s.CheckAtMS = 0
	return s, nil
}

type Activity struct {
	Status string
	// RunningOrQueued includes interrupted work. LiveWorker includes background
	// work and activity on archived workers, and excludes queued instructions.
	RunningOrQueued bool
	LiveWorker      bool
	StagedDelivery  bool
}

// Transition applies a stop or an explicit resume alongside its explanation.
func (a Activity) Transition(status string) (State, error) {
	switch {
	case a.LiveWorker:
		return State{}, ErrWorking
	case a.StagedDelivery:
		return State{}, ErrStaged
	case status == Stopped && editable(a.Status), status == Pending && a.Status == Stopped:
		return State{Status: status}, nil
	default:
		return State{}, ErrNotOpen
	}
}

func Start(current string, blocked bool) (string, error) {
	if blocked || !active(current) {
		return "", ErrNotOpen
	}
	return InProgress, nil
}

func CheckWork(status string, moving, blocked bool) error {
	if moving && (blocked || status == Pending) {
		return errors.New("an active task cannot be pending or have unfinished prerequisites")
	}
	return nil
}

func (a Activity) CheckClose(target string) error {
	switch {
	case target != Completed && target != Cancelled:
		return fmt.Errorf("invalid closing task status %q", target)
	case target == Cancelled && a.StagedDelivery:
		return ErrStaged
	case !IsOpen(a.Status):
		return ErrNotOpen
	case a.Status == Stopped:
		if target != Cancelled {
			return ErrStopped
		}
	case a.RunningOrQueued:
		return ErrWorking
	}
	return nil
}

func CheckRecipient(id int64, requested, recipient, name string) error {
	if requested != recipient {
		return fmt.Errorf("#%d is owed to %s; deliver it where they asked", id, cmp.Or(name, "the user"))
	}
	return nil
}
