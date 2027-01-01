package acp

import (
	"context"
	"fmt"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

type AskUserInput = protocol.AskUserInput
type UserQuestion = protocol.UserQuestion

type AskUserOutput struct {
	Answers     map[string]InteractiveAnswerValue `json:"answers"`
	QuestionSeq int64                             `json:"question_seq,omitempty"`
	Cancelled   bool                              `json:"cancelled,omitempty"`
}

func (m *Manager) AskUser(ctx context.Context, sessionID string, input AskUserInput) (AskUserOutput, error) {
	if sessionID == "" {
		return AskUserOutput{}, fmt.Errorf("ask_user requires a current Jaz thread")
	}
	job := m.jobByID(sessionID)
	if job == nil {
		return AskUserOutput{}, fmt.Errorf("current Jaz thread is not active")
	}
	permission, err := input.Permission(sessionID, newPermissionID())
	if err != nil {
		return AskUserOutput{}, err
	}
	if input.Task != 0 {
		store, ok := m.store.(interface {
			AskCommitment(storage.Commitment, sessionevents.Event) (sessionevents.Event, error)
		})
		if !ok {
			return AskUserOutput{}, fmt.Errorf("task questions require a bot")
		}
		event, err := store.AskCommitment(storage.Commitment{ID: input.Task, BotID: sessionID}, sessionevents.Event{SessionID: sessionID, At: time.Now().UTC(), Type: "permission_request", Permission: &permission})
		if err != nil {
			return AskUserOutput{}, err
		}
		m.touchJobAttention(job)
		if m.Events != nil {
			m.Events.Publish(event)
		}
		return AskUserOutput{QuestionSeq: event.Seq}, nil
	}
	prepare := func(answers map[string]InteractiveAnswerValue) (map[string]InteractiveAnswerValue, error) {
		return protocol.QuestionAnswers(permission.Questions, answers)
	}
	answer := m.awaitPermissionAnswer(ctx, job, permission, prepare)
	if answer.err != nil {
		return AskUserOutput{}, answer.err
	}
	out := AskUserOutput{Answers: answer.Answers, Cancelled: answer.Answers == nil}
	if out.Cancelled {
		out.Answers = map[string]InteractiveAnswerValue{}
	}
	return out, nil
}
