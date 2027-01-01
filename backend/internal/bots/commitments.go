package bots

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/botcommitment"
)

// CommitmentStore keeps what bots owe. A commitment closes as done only in
// the write that delivers it: DeliverMessage, a queued turn's or a finished
// turn's delivery.
type CommitmentStore interface {
	OpenCommitment(storage.Commitment) (storage.Commitment, error)
	UpdateCommitment(storage.Commitment, ...sessionevents.Event) error
	DropCommitment(id int64, why string, at time.Time) error
	LoadCommitment(id int64) (storage.Commitment, error)
	ListOpenCommitments(ctx context.Context, botID string) ([]storage.Commitment, error)
	ListClosedCommitments(ctx context.Context, botID string, since time.Time) ([]storage.Commitment, error)
	DeliverMessage(event sessionevents.Event, closes []int64) (sessionevents.Event, error)
	AskCommitment(storage.Commitment, sessionevents.Event) (sessionevents.Event, error)
	TransitionCommitment(storage.Commitment, sessionevents.Event) (sessionevents.Event, error)
	ListWatchBots() ([]string, error)
}

type Commit = botcommitment.Change

func (s *Service) Commit(threadID string, change Commit) (int64, error) {
	record, session, err := s.load(threadID)
	if err != nil || record.Kind != KindBot {
		return 0, errors.New("tasks are kept in a bot's own chat")
	}
	var state botcommitment.State
	if change.ID != 0 {
		current, err := s.open(threadID, change.ID)
		if err != nil {
			return 0, err
		}
		state.Status = current.Status
		state.QuestionSeq = current.QuestionSeq
		state.ReplySeq = current.ReplySeq
	}
	action, err := state.Plan(change)
	if err != nil {
		return 0, err
	}
	task := storage.Commitment{ID: change.ID, BotID: threadID, Name: change.Name, Request: change.Request, Note: change.Next}
	withoutMessage := func(id int64, err error) (int64, error) {
		if err == nil {
			s.events.Publish(sessionevents.Event{SessionID: threadID, Type: sessionevents.TypeBotTasks})
		}
		return id, err
	}
	switch action {
	case botcommitment.Create:
		if session.Turn != nil {
			task.OpenedTurn = session.Turn.StartedAt
			if session.Turn.Output != nil {
				task.Requester = session.Turn.Output.ReplyTo
			}
		}
		commitment, err := s.store.OpenCommitment(task)
		return withoutMessage(commitment.ID, err)
	case botcommitment.Transition:
		task.Status = change.Status
		var stopped *sessionevents.TaskChange
		if task.Status == storage.CommitmentStopped {
			stopped = &sessionevents.TaskChange{IDs: []int64{task.ID}, Status: task.Status}
		}
		event, err := s.store.TransitionCommitment(task, taskMessage(session, change.Message, stopped))
		if err == nil {
			s.events.Publish(event)
		}
		return task.ID, err
	case botcommitment.Complete:
		return task.ID, s.Say(threadID, change.Message, task.ID)
	case botcommitment.Cancel:
		return withoutMessage(task.ID, s.store.DropCommitment(task.ID, change.Message, time.Now()))
	}
	task.Status = change.Status
	task.QuestionSeq = state.QuestionSeq
	task.CheckAt = change.CheckAt
	task.DependsOn = change.DependsOn
	if action == botcommitment.Ask {
		event, err := s.store.AskCommitment(task, taskMessage(session, change.Message, &sessionevents.TaskChange{IDs: []int64{task.ID}, Status: storage.CommitmentWaitingForUser}))
		if err == nil {
			s.events.Publish(event)
		}
		return task.ID, err
	}
	if change.AnsweredQuestion != 0 && state.Status == storage.CommitmentWaitingForUser && (change.Status == storage.CommitmentPending || change.Status == storage.CommitmentInProgress) {
		events, err := s.store.LoadSessionQuestionEvents(threadID)
		if err != nil {
			return 0, err
		}
		for _, event := range protocol.BotQuestions(events, threadID, nil) {
			if event.Seq != change.AnsweredQuestion {
				continue
			}
			answer := event.Permission.ChatAnswer()
			responses := []sessionevents.Event{{SessionID: threadID, Type: "permission_response", Permission: &answer}}
			if err := s.store.UpdateCommitment(task, responses...); err != nil {
				return 0, err
			}
			s.events.Publish(responses[0])
			return task.ID, nil
		}
	}
	return withoutMessage(task.ID, s.store.UpdateCommitment(task))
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
		if err := botcommitment.CheckRecipient(id, thread, to, name); err != nil {
			return err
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
