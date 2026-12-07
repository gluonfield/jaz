package bots

import (
	"cmp"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// CommitmentStore keeps what bots owe. A commitment closes as done only in
// the write that delivers it: DeliverMessage, a queued turn's or a finished
// turn's delivery.
type CommitmentStore interface {
	OpenCommitment(storage.Commitment) (storage.Commitment, error)
	UpdateCommitment(storage.Commitment) error
	DropCommitment(id int64, why string, at time.Time) error
	LoadCommitment(id int64) (storage.Commitment, error)
	ListOpenCommitments(botID string) ([]storage.Commitment, error)
	ListClosedCommitments(botID string, since time.Time) ([]storage.Commitment, error)
	DeliverMessage(event sessionevents.Event, closes []int64) (sessionevents.Event, error)
	AskCommitment(storage.Commitment, sessionevents.Event) (sessionevents.Event, error)
	TransitionCommitment(storage.Commitment, sessionevents.Event) (sessionevents.Event, error)
	ListWatchBots() ([]string, error)
}

type Commit struct {
	ID               int64
	Name             string
	Request          string
	Next             string
	Status           string
	Message          string
	DependsOn        *[]int64
	AnsweredQuestion int64
	CheckAt          *time.Time
}

func (s *Service) Commit(threadID string, change Commit) (int64, error) {
	record, session, err := s.load(threadID)
	if err != nil || record.Kind != KindBot {
		return 0, errors.New("tasks are kept in a bot's own chat")
	}
	name := strings.TrimSpace(change.Name)
	request := strings.TrimSpace(change.Request)
	next := strings.TrimSpace(change.Next)
	message := strings.TrimSpace(change.Message)
	if change.ID == 0 {
		if request == "" {
			return 0, errors.New("request is required to create a task")
		}
		task := storage.Commitment{BotID: threadID, Name: name, Request: request, Note: next}
		if session.Turn != nil {
			task.OpenedTurn = session.Turn.StartedAt
		}
		if session.Turn != nil && session.Turn.Output != nil {
			task.Requester = session.Turn.Output.ReplyTo
		}
		commitment, err := s.store.OpenCommitment(task)
		return commitment.ID, err
	}
	commitment, err := s.open(threadID, change.ID)
	if err != nil {
		return 0, err
	}
	status := cmp.Or(change.Status, commitment.Status)
	if status == storage.CommitmentStopped || commitment.Status == storage.CommitmentStopped && status != storage.CommitmentDropped {
		if message == "" || name != "" || request != "" || next != "" || change.DependsOn != nil || change.CheckAt != nil || change.AnsweredQuestion != 0 || commitment.Status == storage.CommitmentStopped && status != storage.CommitmentPending {
			return 0, errors.New("stopping requires status stopped and an explanation; resuming requires status pending and a justified message only")
		}
		commitment.Status = status
		var stopped *sessionevents.TaskChange
		if status == storage.CommitmentStopped {
			stopped = &sessionevents.TaskChange{IDs: []int64{commitment.ID}, Status: status}
		}
		event, err := s.store.TransitionCommitment(commitment, taskMessage(session, message, stopped))
		if err == nil {
			s.events.Publish(event)
		}
		return commitment.ID, explain(err)
	}
	if status == storage.CommitmentDone || status == storage.CommitmentDropped {
		if message == "" || name != "" || request != "" || next != "" || change.DependsOn != nil || change.CheckAt != nil || change.AnsweredQuestion != 0 {
			return 0, errors.New("completing or cancelling requires status and message only")
		}
		if status == storage.CommitmentDone {
			return commitment.ID, s.Say(threadID, message, commitment.ID)
		}
		return commitment.ID, explain(s.store.DropCommitment(commitment.ID, message, time.Now()))
	}
	if status != storage.CommitmentPending && status != storage.CommitmentInProgress && status != storage.CommitmentWaitingForUser {
		return 0, fmt.Errorf("invalid task status %q", status)
	}
	if commitment.Status == storage.CommitmentWaitingForUser && status != commitment.Status {
		if change.AnsweredQuestion != commitment.QuestionSeq || commitment.ReplySeq == 0 {
			return 0, errors.New("resuming requires answered_question matching the current question and a new user reply")
		}
	}
	if status == storage.CommitmentWaitingForUser && change.CheckAt != nil {
		return 0, errors.New("check_at is for active tasks; waiting_for_user waits for the user's answer")
	}
	commitment.CheckAt = change.CheckAt
	commitment.Name = name
	commitment.Request = request
	commitment.Note = next
	commitment.DependsOn = nil
	if change.DependsOn != nil {
		commitment.DependsOn = append([]int64{}, *change.DependsOn...)
	}
	commitment.Status = change.Status
	if status == storage.CommitmentWaitingForUser && message != "" {
		event, err := s.store.AskCommitment(commitment, taskMessage(session, message, &sessionevents.TaskChange{IDs: []int64{commitment.ID}, Status: status}))
		if err == nil {
			s.events.Publish(event)
		}
		return commitment.ID, err
	}
	if message != "" {
		return 0, errors.New("message is used with waiting_for_user, completed or cancelled")
	}
	return commitment.ID, s.store.UpdateCommitment(commitment)
}

// taskMessage is a bot's message in its own chat that changes its tasks as
// change says; a task resuming changes nothing the person is told.
func taskMessage(session storage.Session, text string, change *sessionevents.TaskChange) sessionevents.Event {
	return sessionevents.Event{
		SessionID: session.ID, Type: sessionevents.TypeRoomMessage, At: time.Now().UTC(),
		RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", BotID: session.ID, Name: session.Title, Text: text, Task: change, Answers: answering(session)},
	}
}

// delivers checks that a message from a bot's own thread reaching to, a
// thread or empty for the user, may close the commitments in done: each
// must be the bot's, open and owed to exactly that thread.
func (s *Service) delivers(threadID, to string, done []int64) error {
	for _, id := range done {
		thread, name, err := s.owed(threadID, id)
		if err != nil {
			return err
		}
		if thread != to {
			return fmt.Errorf("#%d is owed to %s; deliver it where they asked", id, cmp.Or(name, "the user"))
		}
	}
	return nil
}

// owed is the thread one of a bot's open commitments is owed to and who asked
// there.
func (s *Service) owed(botID string, id int64) (string, string, error) {
	commitment, err := s.open(botID, id)
	if err != nil {
		return "", "", err
	}
	return owedTo(s.store, commitment)
}

func (s *Service) open(botID string, id int64) (storage.Commitment, error) {
	commitment, err := s.store.LoadCommitment(id)
	if err == nil && (commitment.BotID != botID || !commitment.IsOpen()) {
		err = storage.ErrCommitmentNotOpen
	}
	if err != nil {
		return storage.Commitment{}, fmt.Errorf("#%d: %w", id, err)
	}
	return commitment, nil
}

// owedTo is the thread a commitment's result goes to and the name of who
// asked there; both empty when the user asked or that thread is gone.
func owedTo(store PromptStore, commitment storage.Commitment) (string, string, error) {
	thread, err := recipient(store, commitment.Requester)
	if thread == "" || err != nil {
		return "", "", err
	}
	_, name := author(store, thread)
	return thread, name, nil
}

// explain tells an agent what to do about a commitment that cannot close.
func explain(err error) error {
	if errors.Is(err, storage.ErrCommitmentWorking) {
		return fmt.Errorf("%w; wait for its result or stop it with stop_thread", err)
	}
	return err
}

// standing says what a commitment waits on, or that nothing moves on it.
func standing(commitment storage.Commitment) string {
	switch {
	case commitment.Status == storage.CommitmentStopped:
		return " · stopped: dormant; resume only to pending with a justified message after relevant user direction or changed conditions"
	case commitment.Status == storage.CommitmentWaitingForUser:
		if commitment.ReplySeq > 0 {
			return fmt.Sprintf(" · question #%d has a new user reply; resume with answered_question only if it answers this question", commitment.QuestionSeq)
		}
		return fmt.Sprintf(" · waiting on the user: question #%d", commitment.QuestionSeq)
	case commitment.CheckAt != nil:
		return " · check at " + commitment.CheckAt.Format(time.RFC3339)
	case commitment.Blocked:
		return fmt.Sprintf(" · prerequisites: %v", commitment.DependsOn)
	case commitment.Moving:
		return " · work is running"
	case commitment.Stalled:
		return " · stalled: no thread is working; resume this task"
	}
	return " · nothing moves on it"
}
