package acp

import (
	"context"
	"fmt"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/protocol"
)

func (m *Manager) resolveQuestion(ctx context.Context, job *jobState, pending *pendingPermission, req InteractiveAnswer, answers map[string]InteractiveAnswerValue) error {
	<-pending.published
	if pending.err != nil {
		return pending.err
	}
	m.permissionMu.Lock()
	if m.pendingPermission[req.RequestID] != pending {
		m.permissionMu.Unlock()
		return m.answerSavedQuestion(ctx, req)
	}
	pending.resolving = true
	m.permissionMu.Unlock()

	resolved := pending.request
	resolved.Status = "selected"
	resolved.SelectedOptionID = "answered"
	resolved.Answers = make(map[string][]string, len(resolved.Questions))
	for _, question := range resolved.Questions {
		resolved.Answers[question.ID] = protocol.TrimmedAnswers(answers[question.ID].Answers)
	}
	err := m.publishPermission(job, resolved, "permission_response")
	m.permissionMu.Lock()
	if err != nil && m.pendingPermission[req.RequestID] == pending {
		pending.resolving = false
		m.permissionMu.Unlock()
		return err
	}
	delete(m.pendingPermission, req.RequestID)
	m.permissionMu.Unlock()
	m.removeJobPermission(job, req.RequestID)
	pending.answer <- permissionAnswer{Answers: answers, err: err}
	return err
}

func (m *Manager) answerSavedQuestion(ctx context.Context, req InteractiveAnswer) error {
	question, err := m.savedQuestion(req.Session, req.RequestID)
	if err != nil {
		return err
	}
	if question.SessionID != "" && question.SessionID != req.Session {
		question, err = m.savedQuestion(question.SessionID, req.RequestID)
		if err != nil {
			return err
		}
	}
	if question.Status == "selected" {
		return nil
	}
	text, err := question.Answer(req.Answers)
	if err != nil {
		return err
	}
	owner := question.SessionID
	if owner == "" {
		owner = req.Session
	}
	if _, err := m.Input(ctx, SendRequest{Session: owner, Message: text, FromUser: true, PlanRequested: req.PlanRequested, ParentVisible: req.ParentVisible || req.Session != owner, questionAnswer: question.ID}); err != nil {
		return err
	}
	events := []sessionevents.Event{{SessionID: owner, Type: "permission_response", Permission: &question}}
	if req.Session != owner {
		events = append(events, sessionevents.Event{SessionID: req.Session, Type: "permission_response", Permission: &question})
	}
	if err := m.recordAndPublishEventListDirect(events); err != nil {
		return err
	}
	m.permissionMu.Lock()
	delete(m.pendingPermission, req.RequestID)
	m.permissionMu.Unlock()
	if job := m.jobByID(owner); job != nil {
		m.removeJobPermission(job, req.RequestID)
	}
	return nil
}

func (m *Manager) savedQuestion(session, id string) (sessionevents.ACPPermission, error) {
	events, err := m.store.LoadSessionQuestionEvents(session)
	if err != nil {
		return sessionevents.ACPPermission{}, err
	}
	for _, question := range sessionevents.Questions(events) {
		if question.ID == id {
			return question, nil
		}
	}
	return sessionevents.ACPPermission{}, fmt.Errorf("question not found in this thread: %s", id)
}

func (m *Manager) cancelQuestions(session, origin string) error {
	m.permissionMu.Lock()
	var publishing []<-chan struct{}
	for _, pending := range m.pendingPermission {
		if pending.sessionID == session {
			publishing = append(publishing, pending.published)
		}
	}
	m.permissionMu.Unlock()
	for _, ready := range publishing {
		<-ready
	}
	events, err := m.store.LoadSessionQuestionEvents(session)
	if err != nil {
		return err
	}
	for _, question := range sessionevents.Questions(events) {
		if !question.QuestionOpen() {
			continue
		}
		if err := m.cancelQuestion(session, question.ID, origin); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) cancelQuestion(session, id, origin string) error {
	defer m.inputLocks.Lock("permission:" + id)()
	question, err := m.savedQuestion(session, id)
	if err == nil && question.SessionID != "" && question.SessionID != session {
		question, err = m.savedQuestion(question.SessionID, id)
	}
	if err != nil || !question.QuestionOpen() {
		return err
	}
	owner := question.SessionID
	if owner == "" {
		owner = session
	}
	question.Status = "cancelled"
	question.Origin = origin
	ids := []string{owner}
	job := m.jobByID(owner)
	if job != nil {
		ids = surfaceSessionIDs(job.eventView())
	} else if owner != session {
		ids = append(ids, session)
	}
	resolved := make([]sessionevents.Event, 0, len(ids))
	for _, id := range ids {
		resolved = append(resolved, sessionevents.Event{SessionID: id, Type: "permission_response", Permission: &question})
	}
	if err := m.recordAndPublishEventListDirect(resolved); err != nil {
		return err
	}
	m.permissionMu.Lock()
	pending := m.pendingPermission[id]
	delete(m.pendingPermission, id)
	var answer chan permissionAnswer
	if pending != nil {
		answer = pending.answer
	}
	m.permissionMu.Unlock()
	if job != nil {
		m.removeJobPermission(job, id)
	}
	if answer != nil {
		answer <- permissionAnswer{}
	}
	return nil
}
