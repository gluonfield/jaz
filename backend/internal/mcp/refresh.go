package mcp

import (
	"cmp"
	"context"
	"errors"
	"reflect"
	"slices"
	"sync"
	"time"

	mcpconfig "github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/tools"
)

func (m *Manager) Refresh(ctx context.Context) {
	m.refresh(ctx, nil, false)
}

func (m *Manager) RefreshLocal(ctx context.Context) {
	m.refresh(ctx, func(server mcpconfig.Server) bool {
		return m.hasLocalServer(server.ID)
	}, false)
}

func (m *Manager) RefreshServer(ctx context.Context, id string) mcpconfig.ServerStatus {
	return m.refreshServer(ctx, id, false)
}

func (m *Manager) refreshServer(ctx context.Context, id string, reconnect bool) mcpconfig.ServerStatus {
	if err := m.refresh(ctx, func(server mcpconfig.Server) bool {
		return server.ID == id
	}, reconnect); err != nil {
		return connectErrorStatus(err)
	}
	return m.Status(id)
}

func (m *Manager) RefreshServersAsync(ids ...string) {
	selected := make(map[string]bool, len(ids))
	for _, id := range ids {
		selected[id] = true
	}
	go func() {
		ctx, cancel := context.WithTimeout(m.ctx, 30*time.Second)
		defer cancel()
		_ = m.refresh(ctx, func(server mcpconfig.Server) bool { return selected[server.ID] }, false)
	}()
}

// refresh checks the servers include selects, each on its own: a server's
// result lands as soon as it is known, without waiting for other servers.
func (m *Manager) refresh(ctx context.Context, include func(mcpconfig.Server) bool, reconnect bool) error {
	generation, err := m.beginRefresh(ctx)
	if err != nil {
		return err
	}
	defer m.refreshing.Done()
	if include == nil {
		defer m.refreshedOnce.Do(func() { close(m.refreshed) })
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(m.ctx, cancel)()
	servers, err := m.servers(nil)
	if err != nil {
		return err
	}
	m.list(generation, servers)
	errs := make([]error, len(servers))
	var wg sync.WaitGroup
	for i, server := range servers {
		if server.Enabled && (include == nil || include(server)) {
			wg.Go(func() { errs[i] = m.check(ctx, generation, server, reconnect) })
		}
	}
	wg.Wait()
	m.wakeRecovery()
	return errors.Join(errs...)
}

func (m *Manager) beginRefresh(ctx context.Context) (uint64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := cmp.Or(ctx.Err(), m.ctx.Err()); err != nil {
		return 0, err
	}
	m.generation++
	m.refreshing.Add(1)
	return m.generation, nil
}

// list drops the sessions of servers that are gone or disabled, unless a
// newer refresh has checked them since.
func (m *Manager) list(generation uint64, servers []mcpconfig.Server) {
	m.mu.Lock()
	if generation > m.listedAt {
		m.listed, m.listedAt = servers, generation
	}
	dropped := map[string]*serverSession{}
	claim := func(id string) bool {
		if m.checked[id] > generation {
			return false
		}
		m.checked[id] = generation
		if session := m.sessions[id]; session != nil {
			dropped[id] = session
			delete(m.sessions, id)
		}
		delete(m.statuses, id)
		return true
	}
	listed := make(map[string]bool, len(servers))
	for _, server := range servers {
		listed[server.ID] = true
		if !server.Enabled && claim(server.ID) {
			m.statuses[server.ID] = serverStatus{ServerStatus: mcpconfig.ServerStatus{Status: "disabled"}}
		}
	}
	for id := range m.statuses {
		if !listed[id] {
			claim(id)
		}
	}
	m.publishToolsLocked()
	m.mu.Unlock()
	closeSessions(dropped)
	if len(dropped) != 0 {
		m.publishCatalog()
	}
}

// check connects to one server once any earlier check of it has finished.
func (m *Manager) check(ctx context.Context, generation uint64, server mcpconfig.Server, reconnect bool) error {
	gate := m.gate(server.ID)
	select {
	case gate <- struct{}{}:
		defer func() { <-gate }()
	case <-ctx.Done():
		return ctx.Err()
	}
	m.mu.RLock()
	previous, superseded := m.sessions[server.ID], m.checked[server.ID] > generation
	m.mu.RUnlock()
	if superseded {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, remoteStatusTimeout)
	defer cancel()
	var result connectResult
	key, err := m.connectionKey(ctx, server)
	if err != nil {
		result.status.ServerStatus = connectErrorStatus(err)
	} else {
		if previous != nil && (reconnect || previous.key != key) {
			previous = nil
		}
		result, err = m.connectForStatus(ctx, server, previous)
		if result.session != nil {
			result.session.key = key
		}
		if err != nil {
			m.log.Warn("mcp server unavailable", "server", server.Name, "error", err)
		}
	}
	m.land(generation, server.ID, result)
	return nil
}

func (m *Manager) gate(id string) chan struct{} {
	m.mu.Lock()
	defer m.mu.Unlock()
	gate := m.gates[id]
	if gate == nil {
		gate = make(chan struct{}, 1)
		m.gates[id] = gate
	}
	return gate
}

// land records a check's result unless a newer check of the server landed
// first, the server has since been removed or disabled, or the manager
// closed, then closes the connection no longer in use.
func (m *Manager) land(generation uint64, id string, result connectResult) {
	m.mu.Lock()
	previous := m.sessions[id]
	landed := m.ctx.Err() == nil && m.checked[id] <= generation &&
		slices.ContainsFunc(m.listed, func(server mcpconfig.Server) bool { return server.ID == id && server.Enabled })
	if landed {
		m.checked[id] = generation
		delete(m.sessions, id)
		if result.session != nil {
			m.sessions[id] = result.session
		}
		republish := !offersSameTools(previous, result.session)
		if !republish {
			result.session.tools = previous.tools
			result.status.ServerStatus = statusWithTools(result.status.ServerStatus, previous.tools)
		}
		m.statuses[id] = result.status
		if republish {
			m.publishToolsLocked()
		}
	}
	live := m.sessions[id]
	m.mu.Unlock()
	closeUnlessLive(previous, live)
	closeUnlessLive(result.session, live)
	if landed && !sameAppCatalog(previous, result.session) {
		m.publishCatalog()
	}
}

// offersSameTools reports whether a check found, on the connection already
// published, the tools it publishes, so their names and every other server's
// stand as they are.
func offersSameTools(published, checked *serverSession) bool {
	return published != nil && checked != nil && published.serverConnection == checked.serverConnection &&
		slices.EqualFunc(published.tools, checked.tools, func(a, b remoteTool) bool {
			return a.serverName == b.serverName && a.hasView == b.hasView && a.invocation == b.invocation && reflect.DeepEqual(a.spec, b.spec)
		})
}

// closeUnlessLive closes a session unless live still uses its connection.
func closeUnlessLive(session, live *serverSession) {
	if session != nil && (live == nil || session.serverConnection != live.serverConnection) {
		closeSession(session)
	}
}

// publishToolsLocked names the live servers' tools in list order and offers
// them to the registry and the agent proxy.
func (m *Manager) publishToolsLocked() {
	var remoteTools, builtinTools []tools.Tool
	usedNames := map[string]string{}
	for _, server := range m.listed {
		session := m.sessions[server.ID]
		if session == nil {
			continue
		}
		builtin := m.hasLocalServer(server.ID)
		named := make([]remoteTool, 0, len(session.tools))
		for _, rt := range session.tools {
			rt.builtin = builtin
			var name string
			if builtin {
				name = m.builtinToolName(server, rt.spec.Name, usedNames)
				if name == "" {
					continue
				}
			} else {
				name = mappedToolName(server, rt.spec.Name, usedNames)
			}
			rt.definition = tools.Function(name, rt.spec.Description, false, inputSchema(rt.spec.InputSchema))
			named = append(named, rt)
			if builtin {
				builtinTools = append(builtinTools, rt)
			} else {
				remoteTools = append(remoteTools, rt)
			}
		}
		published := *session
		published.tools = named
		m.sessions[server.ID] = &published
		status := m.statuses[server.ID]
		status.ServerStatus = statusWithTools(status.ServerStatus, named)
		m.statuses[server.ID] = status
	}
	m.registry.SetGroup(BuiltinRegistryGroup, builtinTools)
	m.registry.SetGroup(RegistryGroup, remoteTools)
	m.updateProxyLocked()
}

func (m *Manager) publishCatalog() {
	if m.eventBus != nil {
		m.eventBus.Publish(sessionevents.Event{Type: sessionevents.TypeMCPCatalog})
	}
}
