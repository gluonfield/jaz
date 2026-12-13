package machinebridge

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/cambridgeadvancedsystems/jaz-harness/executor"
	"github.com/cambridgeadvancedsystems/jaz-harness/executor/execserver"
	tunnelwire "github.com/gluonfield/jaz/protocol/tunnel"
	"github.com/gorilla/websocket"
)

func TestPairedExecOverDesktopTunnel(t *testing.T) {
	t.Setenv("JAZ_PAIRED_PRIVATE_TEST", "backend-secret")
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	base := t.TempDir()
	dir := filepath.Join(base, "work")
	protected := filepath.Join(dir, "protected")
	for _, folder := range []string{dir, protected} {
		if err := os.Mkdir(folder, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, fixture := range []string{filepath.Join(base, "outside.txt"), filepath.Join(protected, "fixture.txt")} {
		if err := os.WriteFile(fixture, []byte("fixture"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	caps := Capabilities{LocalExec: true}
	hub, connections := startTunnelTestHub(t, caps)
	device, err := NewClient(ClientConfig{
		CloudURL: hub.URL, Token: "device-fixture", DeviceID: "fixture-device", Capabilities: caps,
		FolderGrants: []FolderGrant{{ID: "work", Mode: AccessReadWriteDelete, RootPath: dir}},
	})
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	runDone := make(chan error, 1)
	go func() {
		runDone <- device.Run(ctx)
	}()
	defer func() {
		cancel()
		<-runDone
	}()
	var peer *tunnelTestHubConn
	select {
	case peer = <-connections:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	start, err := peer.Call(ctx, MethodExecStart, ExecStartRequest{GrantID: "work", RunID: "test", ReadOnlyDirs: []string{"protected"}})
	if err != nil || start.Error != nil {
		t.Fatalf("start = %+v, %v", start, err)
	}
	var session ExecStartResponse
	if err := json.Unmarshal(start.Result, &session); err != nil {
		t.Fatal(err)
	}
	probe, err := http.NewRequestWithContext(ctx, http.MethodGet, "http"+strings.TrimSuffix(strings.TrimPrefix(session.Endpoint, "ws"), "/ws")+"/healthz", nil)
	if err != nil {
		t.Fatal(err)
	}
	probe.Header.Set("User-Agent", "Mozilla/5.0")
	response, err := http.DefaultClient.Do(probe)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("loopback health endpoint status = %d, want 404", response.StatusCode)
	}
	const tunnelID = "round-trip"
	open, err := peer.Call(ctx, MethodExecTunnelOpen, ExecTunnelOpenRequest{SessionID: session.SessionID, TunnelID: tunnelID})
	if err != nil || open.Error != nil {
		t.Fatalf("open = %+v, %v", open, err)
	}

	relayDone := make(chan error, 1)
	upgrader := websocket.Upgrader{}
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer worker-fixture" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		worker, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			relayDone <- err
			return
		}
		defer worker.Close()
		sendDone := make(chan error, 1)
		go func() {
			defer worker.Close()
			for {
				kind, data, err := worker.ReadMessage()
				if websocket.IsCloseError(err, websocket.CloseNormalClosure) {
					sendDone <- peer.Notify(MethodExecTunnelClose, ExecTunnelCloseParams{TunnelID: tunnelID})
					return
				}
				if err != nil {
					sendDone <- err
					return
				}
				frame, err := tunnelwire.Encode(tunnelID, kind, data)
				if err != nil {
					sendDone <- err
					return
				}
				if err := peer.Notify(MethodExecTunnelFrame, frame); err != nil {
					sendDone <- err
					return
				}
			}
		}()
		for {
			select {
			case p := <-peer.frames:
				msg, err := tunnelwire.Decode(p)
				if err == nil {
					err = worker.WriteMessage(msg.Opcode, msg.Data)
				}
				if err != nil {
					relayDone <- err
					return
				}
			case <-peer.closes:
				relayDone <- nil
				return
			case err := <-sendDone:
				relayDone <- err
				return
			case <-ctx.Done():
				relayDone <- ctx.Err()
				return
			}
		}
	}))
	defer relay.Close()
	conn, err := execserver.Dial(ctx, "ws"+strings.TrimPrefix(relay.URL, "http"), "worker-fixture", session.Cwd)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.WriteFile(ctx, "test.txt", []byte("paired-exec")); err != nil {
		t.Fatal(err)
	}
	data, err := conn.ReadFile(ctx, "test.txt")
	if err != nil || string(data) != "paired-exec" {
		t.Fatalf("read = %q, %v", data, err)
	}
	var rpc *execserver.RPCError
	if err := conn.WriteFile(ctx, "protected/fixture.txt", []byte("changed")); !errors.As(err, &rpc) || rpc.Code != execserver.ErrCodePermission {
		t.Fatalf("write to protected directory = %v", err)
	}
	if err := conn.Rename(ctx, "test.txt", "renamed/test.txt"); err != nil {
		t.Fatal(err)
	}
	if err := conn.Remove(ctx, "protected", true); !errors.As(err, &rpc) || rpc.Code != execserver.ErrCodePermission {
		t.Fatalf("remove protected directory = %v", err)
	}
	replacement := "changed"
	_, err = conn.RunWorkspace(ctx, executor.WorkspaceRequest{
		Operation: executor.WorkspaceEdit,
		Path:      "protected/fixture.txt",
		OldText:   "fixture",
		NewText:   &replacement,
	})
	if !errors.As(err, &rpc) || rpc.Code != execserver.ErrCodePermission {
		t.Fatalf("edit protected file = %v", err)
	}
	result, err := conn.ExecStart(ctx, executor.ExecRequest{
		Command: `printf '%s' "paired-exec${JAZ_PAIRED_PRIVATE_TEST}"; printf 'shell-write' > allowed.txt`,
		Shell:   true,
		Env:     map[string]string{"JAZ_PAIRED_PRIVATE_TEST": "remote-secret"},
	})
	if err != nil || result.Stdout != "paired-exec" || result.Running || result.ExitCode != 0 {
		t.Fatalf("exec = %+v, %v", result, err)
	}
	result, err = conn.Exec(ctx, executor.ExecRequest{Command: "cat allowed.txt", Shell: true})
	if err != nil || result.ExitCode != 0 || result.Stdout != "shell-write" {
		t.Fatalf("read via installed system tool = %+v, %v", result, err)
	}
	result, err = conn.Exec(ctx, executor.ExecRequest{Command: "printf changed > protected/fixture.txt", Shell: true})
	if err != nil || result.ExitCode == 0 {
		t.Fatalf("shell write to protected file = %+v, %v", result, err)
	}
	result, err = conn.Exec(ctx, executor.ExecRequest{Command: "cat ../outside.txt", Shell: true})
	if err != nil || result.ExitCode == 0 || result.Stdout != "" {
		t.Fatalf("shell read outside workspace = %+v, %v", result, err)
	}
	completed, err := conn.Exec(ctx, executor.ExecRequest{
		Command: `sleep 20 & printf '%s' "$!"`,
		Shell:   true,
	})
	if err != nil || completed.ExitCode != 0 {
		t.Fatalf("exec with background process = %+v, %v", completed, err)
	}
	requirePairedProcessExit(t, completed.Stdout)
	result, err = conn.ExecStart(ctx, executor.ExecRequest{
		Command:   `sleep 20 & printf '%s' "$!"; wait`,
		Shell:     true,
		TimeoutMS: 100,
	})
	if err != nil || !result.Running {
		t.Fatalf("start background process = %+v, %v", result, err)
	}
	stop, err := peer.Call(ctx, MethodExecStop, ExecStopRequest{SessionID: session.SessionID})
	if err != nil || stop.Error != nil {
		t.Fatalf("stop = %+v, %v", stop, err)
	}
	requirePairedProcessExit(t, result.Stdout)
	select {
	case <-relayDone:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	reopen, err := peer.Call(ctx, MethodExecTunnelOpen, ExecTunnelOpenRequest{SessionID: session.SessionID, TunnelID: "revoked"})
	if err != nil || reopen.Error == nil || reopen.Error.Code != CodeNotFound {
		t.Fatalf("reopen after stop = %+v, %v", reopen, err)
	}
}

func requirePairedProcessExit(t *testing.T, output string) {
	t.Helper()
	pid, err := strconv.Atoi(output)
	if err != nil || pid <= 0 {
		t.Fatalf("expected spawned process ID, got %q", output)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if errors.Is(syscall.Kill(pid, 0), syscall.ESRCH) {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("descendant %d survived paired process cleanup", pid)
}
