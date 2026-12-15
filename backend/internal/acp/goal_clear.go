package acp

import "context"

func (m *Manager) ClearGoal(_ context.Context, ref string) error {
	job, err := m.job(ref)
	if err == nil {
		job.sendMu.Lock()
		defer job.sendMu.Unlock()
	}
	return m.clearGoal(ref, job)
}

func (m *Manager) clearGoal(ref string, job *jobState) error {
	if job != nil {
		job.mu.Lock()
		defer job.mu.Unlock()
	}
	session, err := m.store.LoadSession(ref)
	if err != nil {
		return err
	}
	event, err := m.store.UpdateSessionGoal(session.ID, nil, nil)
	if err != nil {
		return err
	}
	if job != nil {
		job.UpdatedAt = event.At
		job.LastEventAt = event.At
		if job.turn != nil {
			job.turn.goalRequested = false
		}
	}
	if m.Events != nil {
		m.Events.Publish(event)
	}
	return nil
}
