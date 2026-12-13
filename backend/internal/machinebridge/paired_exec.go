package machinebridge

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/cambridgeadvancedsystems/jaz-harness/executor/execserver"
	tunnelwire "github.com/gluonfield/jaz/protocol/tunnel"
	"github.com/google/uuid"
)

type pairedExecSession struct {
	http    *http.Server
	exec    *execserver.Server
	cleanup func() error
}

func (s pairedExecSession) close() error {
	_ = s.http.Close()
	_ = s.exec.Close()
	if s.cleanup != nil {
		return s.cleanup()
	}
	return nil
}

type pairedExecLauncher struct {
	guard    *PolicyGuard
	mu       sync.Mutex
	closed   bool
	sessions map[string]pairedExecSession
}

func newPairedExecLauncher(guard *PolicyGuard) *pairedExecLauncher {
	return &pairedExecLauncher{guard: guard, sessions: make(map[string]pairedExecSession)}
}

func (l *pairedExecLauncher) Start(ctx context.Context, req ExecStartRequest) (ExecStartResponse, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return ExecStartResponse{}, ErrDeviceOffline
	}
	if len(l.sessions) >= maxExecTunnelsPerConn {
		return ExecStartResponse{}, fmt.Errorf("%w: too many paired exec sessions", ErrConflict)
	}
	if err := ctx.Err(); err != nil {
		return ExecStartResponse{}, err
	}
	policy, cwd, err := l.guard.pairedExecPolicy(req)
	if err != nil {
		return ExecStartResponse{}, err
	}
	commands, cleanup, err := policy.commandPolicy(ctx)
	if err != nil {
		return ExecStartResponse{}, err
	}

	started := false
	defer func() {
		if !started && cleanup != nil {
			_ = cleanup()
		}
	}()

	token := rand.Text()
	server, err := execserver.New(execserver.Config{
		Token:             token,
		WorkspaceAccess:   policy.workspaceAccess(),
		CommandPolicy:     commands,
		MaxWSMessageBytes: tunnelwire.MaxFrameBytes,
		MaxOutputBytes:    tunnelwire.MaxFrameBytes / 16,
		MaxReadFileBytes:  tunnelwire.MaxFrameBytes / 2,
		MaxWriteFileBytes: tunnelwire.MaxFrameBytes / 2,
		CheckOrigin: func(r *http.Request) bool {
			return r.Header.Get("Origin") == ""
		},
	})
	if err != nil {
		return ExecStartResponse{}, err
	}
	listen, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		_ = server.Close()
		return ExecStartResponse{}, err
	}
	mux := http.NewServeMux()
	mux.Handle("GET /ws", server.Handler())
	httpSrv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	id := uuid.NewString()
	l.sessions[id] = pairedExecSession{http: httpSrv, exec: server, cleanup: cleanup}
	started = true
	go func() {
		if err := httpSrv.Serve(listen); !errors.Is(err, http.ErrServerClosed) {
			_ = l.Stop(context.Background(), ExecStopRequest{SessionID: id})
		}
	}()
	return ExecStartResponse{SessionID: id, AuthToken: token, Endpoint: "ws://" + listen.Addr().String() + "/ws", Cwd: cwd}, nil
}

func (l *pairedExecLauncher) Stop(_ context.Context, req ExecStopRequest) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	id := strings.TrimSpace(req.SessionID)
	s, ok := l.sessions[id]
	if !ok {
		return fmt.Errorf("%w: unknown exec session %q", ErrNotFound, id)
	}
	if err := s.close(); err != nil {
		return err
	}
	delete(l.sessions, id)
	return nil
}

func (l *pairedExecLauncher) stopSessions() error {
	type result struct {
		id  string
		err error
	}
	results := make(chan result, len(l.sessions))
	for id, session := range l.sessions {
		go func() { results <- result{id, session.close()} }()
	}
	var err error
	for range len(l.sessions) {
		result := <-results
		if result.err == nil {
			delete(l.sessions, result.id)
		}
		err = errors.Join(err, result.err)
	}
	return err
}

func (l *pairedExecLauncher) StopAll() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.stopSessions(); err != nil {
		slog.Warn("stop paired exec sessions", "err", err)
	}
}

func (l *pairedExecLauncher) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.closed = true
	return l.stopSessions()
}
