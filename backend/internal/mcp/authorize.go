package mcp

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	mcpconfig "github.com/gluonfield/jaz/backend/internal/mcpconfig"
	integrationoauth "github.com/gluonfield/jaz/backend/pkg/integrations/oauth"
)

type AuthorizationHook = func(context.Context) error

// Authorize runs the interactive OAuth authorization-code flow for a server,
// persists the resulting token, and reconnects so the server's tools become
// available. Browser clients receive the provider URL immediately and finish
// through the registered callback.
func (m *Manager) Authorize(ctx context.Context, server mcpconfig.Server, opts mcpconfig.AuthorizeOptions) mcpconfig.ServerStatus {
	return m.authorize(ctx, server, opts, nil)
}

func (m *Manager) AuthorizeWithHook(ctx context.Context, server mcpconfig.Server, opts mcpconfig.AuthorizeOptions, onAuthorized AuthorizationHook) mcpconfig.ServerStatus {
	return m.authorize(ctx, server, opts, onAuthorized)
}

func (m *Manager) authorize(ctx context.Context, server mcpconfig.Server, opts mcpconfig.AuthorizeOptions, onAuthorized AuthorizationHook) mcpconfig.ServerStatus {
	if m.ctx.Err() != nil {
		return mcpconfig.ServerStatus{Status: "error", Error: "MCP manager is closed", CheckedAt: time.Now().UTC()}
	}
	if server.Transport == mcpconfig.TransportStdio {
		return mcpconfig.ServerStatus{Status: "error", Error: "Local stdio servers do not use OAuth sign-in", CheckedAt: time.Now().UTC()}
	}
	if server.Transport == mcpconfig.TransportSSE {
		return mcpconfig.ServerStatus{Status: "error", Error: "Legacy SSE OAuth sign-in is not supported; use configured headers or Streamable HTTP", CheckedAt: time.Now().UTC()}
	}
	if m.tokens == nil {
		return mcpconfig.ServerStatus{Status: "error", Error: "token store is not configured", CheckedAt: time.Now().UTC()}
	}
	loopback := server.OAuth.UsesLoopback()
	if loopback && !opts.LoopbackAllowed {
		return mcpconfig.ServerStatus{Status: "error", Error: "Public OAuth sign-in requires a local Jaz backend on this device", CheckedAt: time.Now().UTC()}
	}
	redirectURL := strings.TrimSpace(opts.RedirectURL)
	if redirectURL == "" && !loopback {
		return mcpconfig.ServerStatus{Status: "error", Error: "OAuth redirect URL is not configured", CheckedAt: time.Now().UTC()}
	}
	target := authorizationTarget{oauthIdentityFor(server), redirectURL, onAuthorized != nil}
	tokenID := target.tokenID
	for {
		m.authMu.Lock()
		if err := cmp.Or(ctx.Err(), m.ctx.Err()); err != nil {
			m.authMu.Unlock()
			return authorizationError(err)
		}
		active := m.authFlows[tokenID]
		if active != nil {
			if active.target == target && !opts.ReplacePending && active.ctx.Err() == nil {
				m.authMu.Unlock()
				return active.awaitURL(ctx)
			}
			if !active.claimCallback() {
				m.authMu.Unlock()
				select {
				case <-active.done:
					continue
				case <-ctx.Done():
					return authorizationError(ctx.Err())
				}
			}
			active.cancel()
		}
		flowCtx, cancel := context.WithTimeout(m.ctx, 3*time.Minute)
		pending := newAuthorizationPending(flowCtx)
		pending.target, pending.cancel = target, cancel
		m.authFlows[tokenID] = pending
		m.clearAuthorizationFailure(server.ID)
		m.authMu.Unlock()
		receiver := &callbackReceiver{manager: m, pending: pending}
		go func() {
			defer cancel()
			status := receiver.authorize(flowCtx, server, redirectURL, onAuthorized)
			m.authMu.Lock()
			if m.authFlows[tokenID] == pending {
				m.recordAuthorizationFailure(server.ID, status)
				delete(m.authFlows, tokenID)
			}
			pending.complete(status)
			m.authMu.Unlock()
		}()
		return pending.awaitURL(ctx)
	}
}

func (p *authorizationPending) awaitURL(ctx context.Context) mcpconfig.ServerStatus {
	select {
	case <-p.ready:
		if !p.claimed.Load() && p.ctx.Err() == nil {
			return mcpconfig.ServerStatus{Status: "needs_auth", Error: signInRequired, AuthURL: p.authURL, CheckedAt: time.Now().UTC()}
		}
		select {
		case <-p.done:
			return p.status
		case <-ctx.Done():
			return authorizationError(ctx.Err())
		}
	case <-p.done:
		return p.status
	case <-ctx.Done():
		return authorizationError(ctx.Err())
	}
}

func authorizationError(err error) mcpconfig.ServerStatus {
	return mcpconfig.ServerStatus{Status: "error", Error: err.Error(), CheckedAt: time.Now().UTC()}
}

func (m *Manager) clearAuthorizationFailure(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if current := m.statuses[id]; current.Status == "auth_error" {
		current.Status, current.Error = "needs_auth", signInRequired
		m.statuses[id] = current
		m.wakeRecovery()
	}
}

func (m *Manager) recordAuthorizationFailure(id string, status mcpconfig.ServerStatus) {
	if status.Status == "connected" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	current := m.serverStatusLocked(id)
	if m.ctx.Err() != nil || current.Status == "disabled" {
		return
	}
	if status.Status == "needs_auth" || current.Status == "needs_auth" || current.Status == "auth_error" {
		status.Status = "auth_error"
		status.ToolCount, status.Tools = current.ToolCount, current.Tools
	}
	entry := m.statuses[id]
	entry.ServerStatus = status
	m.statuses[id] = entry
	m.wakeRecovery()
}

func (m *Manager) runAuthorize(ctx context.Context, server mcpconfig.Server, redirectURL string, fetch codeFetcher, onAuthorized AuthorizationHook) mcpconfig.ServerStatus {
	handler := newOAuthHandler(server, m.tokens, &http.Client{Timeout: 10 * time.Second}, &m.oauthGuard)
	handler.redirectURL = redirectURL
	handler.broker = m.broker
	handler.fetch = fetch

	m.mu.RLock()
	previous, hint := m.sessions[server.ID], m.statuses[server.ID].hint
	m.mu.RUnlock()
	if previous != nil && previous.oauth != nil {
		hint = previous.oauth.discoveredChallenge()
	}
	if err := m.authorizeServer(ctx, server, handler, hint); err != nil {
		return authorizationError(err)
	}
	if err := m.runAuthorizationHook(ctx, server.ID, onAuthorized); err != nil {
		return authorizationError(err)
	}

	status := m.refreshServer(ctx, server.ID, true)
	if status.Status == "" {
		return mcpconfig.ServerStatus{Status: "error", Error: "The signed-in server is no longer available", CheckedAt: time.Now().UTC()}
	}
	if status.Status == "needs_auth" {
		status.Error = "MCP server rejected the new OAuth grant"
	}
	return status
}

func (m *Manager) authorizeServer(ctx context.Context, server mcpconfig.Server, handler *oauthHandler, hint *discoveredOAuthChallenge) error {
	if hint != nil && hint.identity == handler.oauthIdentity {
		return handler.authorize(ctx, hint.challenge)
	}
	discoveryCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	resource, discoveryErr := handler.protectedResourceMetadata(discoveryCtx, nil)
	cancel()
	if discoveryErr == nil {
		return handler.authorizeResource(ctx, nil, resource)
	}
	probe := newOAuthHandler(server, nil, handler.httpClient, nil)
	probeCtx, stopProbe := context.WithTimeout(ctx, handler.httpClient.Timeout)
	ss, err := m.connect(probeCtx, server, probe)
	stopProbe()
	closeSession(ss)
	if challenge := probe.authorizationChallenge(); challenge != nil {
		return handler.authorize(ctx, challenge)
	}
	return cmp.Or(err, discoveryErr)
}

func (m *Manager) runAuthorizationHook(ctx context.Context, serverID string, onAuthorized AuthorizationHook) error {
	if onAuthorized == nil {
		return nil
	}
	if err := onAuthorized(ctx); err != nil {
		tokenID := mcpconfig.OAuthConnectionID(serverID)
		unlock := integrationoauth.LockToken(tokenID)
		defer unlock()
		if deleteErr := m.tokens.DeleteToken(ctx, tokenID); deleteErr != nil {
			return fmt.Errorf("%w; rollback token: %v", err, deleteErr)
		}
		return err
	}
	return nil
}

func (m *Manager) OAuthRedirectURL(localCallback string) string {
	return m.broker.RedirectURL(localCallback)
}

type callbackReceiver struct {
	manager  *Manager
	pending  *authorizationPending
	loopback net.Listener
}

type authorizationTarget struct {
	oauthIdentity
	redirectURL string
	withHook    bool
}

type authorizationPending struct {
	target  authorizationTarget
	result  chan mcpconfig.AuthorizationResponse
	ready   chan struct{}
	authURL string
	done    chan struct{}
	status  mcpconfig.ServerStatus
	ctx     context.Context
	cancel  context.CancelFunc
	claimed atomic.Bool
}

func newAuthorizationPending(ctx context.Context) *authorizationPending {
	return &authorizationPending{
		result: make(chan mcpconfig.AuthorizationResponse, 1),
		ready:  make(chan struct{}),
		done:   make(chan struct{}),
		ctx:    ctx,
	}
}

func (p *authorizationPending) complete(status mcpconfig.ServerStatus) {
	p.status = status
	close(p.done)
}

func (p *authorizationPending) claimCallback() bool {
	return p.claimed.CompareAndSwap(false, true)
}

func (r *callbackReceiver) authorize(ctx context.Context, server mcpconfig.Server, redirectURL string, onAuthorized AuthorizationHook) mcpconfig.ServerStatus {
	if server.OAuth.UsesLoopback() {
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			return mcpconfig.ServerStatus{Status: "error", Error: fmt.Sprintf("listen for local OAuth callback: %v", err), CheckedAt: time.Now().UTC()}
		}
		defer listener.Close()
		r.loopback = listener
		redirectURL = "http://" + listener.Addr().String() + mcpconfig.OAuthCallbackPath
	}
	return r.manager.runAuthorize(ctx, server, redirectURL, r.fetch, onAuthorized)
}

func (r *callbackReceiver) fetch(ctx context.Context, authURL string) (mcpconfig.AuthorizationResponse, error) {
	state := authorizationStateFromURL(authURL)
	if state == "" {
		return mcpconfig.AuthorizationResponse{}, errors.New("authorization URL did not include state")
	}
	if r.loopback != nil {
		r.serveLoopback(ctx, state)
	} else {
		if err := r.manager.registerAuthorizationState(state, r.pending); err != nil {
			return mcpconfig.AuthorizationResponse{}, err
		}
		defer r.manager.unregisterAuthorizationState(state, r.pending)
	}

	r.pending.authURL = authURL
	close(r.pending.ready)
	select {
	case res := <-r.pending.result:
		return res, nil
	case <-ctx.Done():
		return mcpconfig.AuthorizationResponse{}, ctx.Err()
	}
}

func (m *Manager) CompleteAuthorization(ctx context.Context, response mcpconfig.AuthorizationResponse) error {
	if response.State == "" {
		return errors.New("authorization state is required")
	}
	pending, ok := m.takeAuthorizationState(response.State)
	if !ok {
		return errors.New("authorization state expired or was not started by Jaz")
	}
	return pending.accept(ctx, response)
}

func (p *authorizationPending) accept(ctx context.Context, response mcpconfig.AuthorizationResponse) error {
	// The callback claim allows one response, even if the browser closes before exchange completes.
	p.result <- response
	select {
	case <-p.done:
		status := p.status
		if status.Status == "connected" {
			return nil
		}
		if status.Error != "" {
			return errors.New(status.Error)
		}
		return fmt.Errorf("authorization finished with status %s", status.Status)
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (m *Manager) registerAuthorizationState(state string, pending *authorizationPending) error {
	m.authMu.Lock()
	defer m.authMu.Unlock()
	if _, exists := m.authStates[state]; exists {
		return errors.New("authorization state is already pending")
	}
	m.authStates[state] = pending
	return nil
}

func (m *Manager) unregisterAuthorizationState(state string, pending *authorizationPending) {
	m.authMu.Lock()
	defer m.authMu.Unlock()
	if m.authStates[state] == pending {
		delete(m.authStates, state)
	}
}

func (m *Manager) takeAuthorizationState(state string) (*authorizationPending, bool) {
	m.authMu.Lock()
	defer m.authMu.Unlock()
	pending, ok := m.authStates[state]
	if ok {
		delete(m.authStates, state)
		if pending.ctx.Err() != nil || !pending.claimCallback() {
			return nil, false
		}
	}
	return pending, ok
}
