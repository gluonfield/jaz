package mcp

import (
	"time"

	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
)

func (m *Manager) Run() {
	refreshErr := m.refresh(m.ctx, nil, false)
	timer := time.NewTimer(30 * time.Second)
	timer.Stop()
	defer timer.Stop()
	var retry <-chan time.Time
	for {
		needed := refreshErr != nil || m.hasRetryableServer()
		if needed && retry == nil {
			timer.Reset(30 * time.Second)
			retry = timer.C
		} else if !needed && retry != nil {
			timer.Stop()
			retry = nil
		}
		select {
		case <-m.ctx.Done():
			return
		case <-m.refreshWake:
		case <-retry:
			retry = nil
			refreshErr = m.refresh(m.ctx, func(server mcpconfig.Server) bool {
				status := m.Status(server.ID)
				return status.Status == "" || status.Retryable
			}, false)
		}
	}
}

func (m *Manager) hasRetryableServer() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, status := range m.statuses {
		if status.Retryable {
			return true
		}
	}
	return false
}

func (m *Manager) wakeRecovery() {
	select {
	case m.refreshWake <- struct{}{}:
	default:
	}
}
