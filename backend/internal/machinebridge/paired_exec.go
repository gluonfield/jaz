package machinebridge

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/cambridgeadvancedsystems/jaz-harness/executor/execserver"
	"github.com/google/uuid"
)

type pairedExecSession struct {
	http *http.Server
	exec *execserver.Server
}

func (s pairedExecSession) close() {
	_ = s.http.Close()
	_ = s.exec.Close()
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
	prepare, err := policy.commandPreparer()
	if err != nil {
		return ExecStartResponse{}, err
	}

	token := rand.Text()
	server, err := execserver.New(execserver.Config{
		Token:             token,
		WorkspaceAccess:   policy.workspaceAccess(),
		PrepareCommand:    prepare,
		WaitCommand:       waitPairedCommand,
		MaxWSMessageBytes: MaxExecTunnelFrameBytes,
		MaxOutputBytes:    MaxExecTunnelFrameBytes / 16,
		MaxReadFileBytes:  MaxExecTunnelFrameBytes / 2,
		MaxWriteFileBytes: MaxExecTunnelFrameBytes / 2,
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
	httpSrv := &http.Server{Handler: server.Handler(), ReadHeaderTimeout: 5 * time.Second}
	id := uuid.NewString()
	l.sessions[id] = pairedExecSession{http: httpSrv, exec: server}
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
	delete(l.sessions, id)
	s.close()
	return nil
}

func (l *pairedExecLauncher) stopSessions() {
	var active sync.WaitGroup
	for id, s := range l.sessions {
		delete(l.sessions, id)
		active.Go(s.close)
	}
	active.Wait()
}

func (l *pairedExecLauncher) StopAll() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.stopSessions()
}

func (l *pairedExecLauncher) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.closed = true
	l.stopSessions()
	return nil
}

func (g *PolicyGuard) execDir(grantID, raw string) (ResolvedPath, error) {
	resolved, err := g.Resolve(grantID, strings.TrimSpace(raw), OpRead)
	if err != nil {
		return ResolvedPath{}, err
	}
	info, err := resolved.Root.Stat(resolved.RelPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ResolvedPath{}, fmt.Errorf("%w: %v", ErrNotFound, err)
		}
		return ResolvedPath{}, err
	}
	if !info.IsDir() {
		return ResolvedPath{}, fmt.Errorf("%w: %q is not a directory", ErrInvalidRequest, raw)
	}
	if _, ok := relWithin(resolved.Root.Name(), filepath.Clean(resolved.RealPath)); !ok {
		return ResolvedPath{}, ErrPathOutsideGrant
	}
	return resolved, nil
}
