package acp

import (
	"context"
	"slices"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type permissionAnswer struct {
	err      error
	OptionID string
	Answers  map[string]InteractiveAnswerValue
}

type pendingPermission struct {
	sessionID      string
	request        sessionevents.ACPPermission
	prepareAnswers answerPreparer
	answer         chan permissionAnswer
	published      chan struct{}
	resolving      bool // The writer owns delivery to answer, even if the caller detaches.
	err            error
}

type answerPreparer func(map[string]InteractiveAnswerValue) (map[string]InteractiveAnswerValue, error)

func (m *Manager) awaitPermissionAnswer(ctx context.Context, job *jobState, permission sessionevents.ACPPermission, prepare answerPreparer) permissionAnswer {
	job.mu.RLock()
	permission.SessionID = job.ID
	if job.turn != nil {
		permission.TurnStartedAt = job.turn.startedAt
	}
	job.mu.RUnlock()
	if reader, ok := m.store.(storage.MessageRecordReader); ok {
		records, err := reader.LoadMessageRecords(job.ID)
		if err == nil {
			var seq int64
			if len(records) > 0 {
				seq = records[len(records)-1].Seq
			}
			permission.AfterMessageSeq = &seq
		} else {
			m.log.Warn("read question conversation boundary", "session", job.ID, "error", err)
		}
	}
	pending := &pendingPermission{
		sessionID: job.ID, request: permission, prepareAnswers: prepare,
		answer: make(chan permissionAnswer, 1), published: make(chan struct{}),
	}
	m.permissionMu.Lock()
	if ctx.Err() != nil || job.hasQueuedPromptSuccessor() {
		m.permissionMu.Unlock()
		return permissionAnswer{}
	}
	m.pendingPermission[permission.ID] = pending
	m.permissionMu.Unlock()
	m.setJobPermission(job, permission)
	pending.err = m.publishPermission(job, permission, "permission_request")
	close(pending.published)
	if pending.err != nil {
		m.permissionMu.Lock()
		delete(m.pendingPermission, permission.ID)
		m.permissionMu.Unlock()
		m.removeJobPermission(job, permission.ID)
		return permissionAnswer{err: pending.err}
	}

	select {
	case answer := <-pending.answer:
		return answer
	case <-ctx.Done():
		m.permissionMu.Lock()
		wait := m.pendingPermission[permission.ID] == nil || pending.resolving
		delete(m.pendingPermission, permission.ID)
		m.permissionMu.Unlock()
		if wait {
			return <-pending.answer
		}
		m.removeJobPermission(job, permission.ID)
		if len(permission.Questions) > 0 {
			return permissionAnswer{}
		}
		permission.Status = "cancelled"
		permission.Origin = "unknown"
		m.publishPermission(job, permission, "permission_response")
		return permissionAnswer{}
	}
}

// AwaitsAnswer reports whether a question or plan decision held open right
// now shows in sessionID's thread, its own or one a child thread surfaces
// there. Questions remain open when their original tool or turn ends.
func (m *Manager) AwaitsAnswer(sessionID string) bool {
	m.permissionMu.Lock()
	asking := make([]string, 0, len(m.pendingPermission))
	for _, pending := range m.pendingPermission {
		asking = append(asking, pending.sessionID)
	}
	m.permissionMu.Unlock()
	for _, id := range asking {
		if job := m.jobByID(id); job != nil && slices.Contains(surfaceSessionIDs(job.eventView()), sessionID) {
			return true
		}
	}
	open, err := m.store.HasOpenQuestion(sessionID)
	if err != nil {
		m.log.Error("read pending questions", "session", sessionID, "error", err)
		return false
	}
	return open
}

func (m *Manager) cancelPendingPermissions(sessionID, origin string) {
	m.permissionMu.Lock()
	pending := m.takePendingPermissionsLocked(sessionID, "")
	m.permissionMu.Unlock()
	m.cancelPendingPermissionList(pending, origin)
}

func (m *Manager) cancelPendingPermissionsForSteer(job *jobState, slot *steerSlot, answering string) <-chan struct{} {
	if job.promptQueue != nil {
		// A tool waiting for input must see the queued prompt before it returns.
		slot.onSent = func() {
			m.permissionMu.Lock()
			if !job.promptQueue.HasPendingPrompt() {
				m.permissionMu.Unlock()
				return
			}
			pending := m.takePendingPermissionsLocked(job.ID, answering)
			m.permissionMu.Unlock()
			m.cancelPendingPermissionList(pending, "user_input")
		}
		return nil
	}
	m.permissionMu.Lock()
	pending := m.takePendingPermissionsLocked(job.ID, answering)
	var handoff <-chan struct{}
	if len(pending) > 0 {
		handoff = job.requirePromptHandoff(slot.done)
	} else {
		handoff = job.currentPromptHandoff(slot.done)
	}
	m.permissionMu.Unlock()
	m.cancelPendingPermissionList(pending, "user_input")
	return handoff
}

func (m *Manager) takePendingPermissionsLocked(sessionID, answering string) []*pendingPermission {
	pending := make([]*pendingPermission, 0)
	for id, candidate := range m.pendingPermission {
		if candidate.sessionID == sessionID && id != answering {
			pending = append(pending, candidate)
			delete(m.pendingPermission, id)
		}
	}
	return pending
}

func (m *Manager) cancelPendingPermissionList(pending []*pendingPermission, origin string) {
	for _, candidate := range pending {
		<-candidate.published
		if candidate.resolving {
			continue
		}
		if len(candidate.request.Questions) > 0 {
			if job := m.jobByID(candidate.sessionID); job != nil {
				m.removeJobPermission(job, candidate.request.ID)
			}
			candidate.answer <- permissionAnswer{}
			continue
		}
		cancelled := candidate.request
		cancelled.Status = "cancelled"
		cancelled.Origin = origin
		if job := m.jobByID(candidate.sessionID); job != nil {
			m.removeJobPermission(job, candidate.request.ID)
			m.publishPermission(job, cancelled, "permission_response")
		}
		if candidate.answer != nil {
			candidate.answer <- permissionAnswer{}
		}
	}
}

func (m *Manager) hasLivePermissionWaiter(sessionID string) bool {
	m.permissionMu.Lock()
	defer m.permissionMu.Unlock()
	for _, pending := range m.pendingPermission {
		if pending.sessionID == sessionID {
			return true
		}
	}
	return false
}
