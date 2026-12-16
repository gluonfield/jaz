package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gorilla/websocket"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMachineBridgeCallsOnlySharedLocalMCPServers(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	type input struct {
		Text string `json:"text"`
	}
	remote := mcpsdk.NewServer(&mcpsdk.Implementation{Name: "device-fixture", Version: "1"}, nil)
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "echo"}, func(_ context.Context, _ *mcpsdk.CallToolRequest, in input) (*mcpsdk.CallToolResult, input, error) {
		return nil, in, nil
	})
	mcpServer := httptest.NewServer(mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server {
		return remote
	}, &mcpsdk.StreamableHTTPOptions{JSONResponse: true}))
	defer mcpServer.Close()
	config := mcpconfig.ServerInput{Name: "Echo", URL: mcpServer.URL, Enabled: true}
	allowed, err := store.CreateMCPServer(config)
	if err != nil {
		t.Fatal(err)
	}
	config.Name = "Private Echo"
	private, err := store.CreateMCPServer(config)
	if err != nil {
		t.Fatal(err)
	}
	upgrader := websocket.Upgrader{}
	replies := make(chan machinebridge.Frame, 2)
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/auth/me" {
			_, _ = w.Write([]byte(`{"user_id":"user","org_id":"org"}`))
			return
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		var frame machinebridge.Frame
		var hello machinebridge.HelloRequest
		if conn.ReadJSON(&frame) != nil || json.Unmarshal(frame.Params, &hello) != nil {
			t.Error("could not read bridge hello")
			return
		}
		payload, _ := json.Marshal(machinebridge.NegotiateHello(hello, machinebridge.CurrentProtocolVersion, machinebridge.Capabilities{LocalMCPs: []string{allowed.ID, private.ID}}))
		if err := conn.WriteJSON(machinebridge.Frame{ID: frame.ID, Result: payload}); err != nil {
			t.Error(err)
			return
		}
		for _, id := range []string{allowed.ID, private.ID} {
			args, _ := json.Marshal(map[string]any{"plugin_id": id, "tool": "echo", "arguments": input{Text: "through the bridge"}})
			if err := conn.WriteJSON(machinebridge.Frame{ID: id, Method: machinebridge.MethodMCPCall, Params: args}); err != nil {
				t.Error(err)
				return
			}
			var response machinebridge.Frame
			if err := conn.ReadJSON(&response); err != nil {
				t.Error(err)
				return
			}
			replies <- response
		}
		_, _, _ = conn.ReadMessage()
	}))
	defer hub.Close()
	acc := storage.CloudAccount{ID: "workspace", BaseURL: hub.URL, UserID: "user", OrgID: "org", Token: "fixture-token"}
	if err := store.ApplyCloudWorkspaceChange(t.Context(), storage.CloudWorkspaceChange{SignIn: &acc, ActiveID: cloudsync.LocalWorkspaceID}); err != nil {
		t.Fatal(err)
	}
	bridge := NewMachineBridge(machineBridgeDeps{Store: store, Cloud: cloudsync.New(store, nil)}).Supervisor
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	bridge.Start(ctx)
	defer bridge.Stop(context.Background())
	if _, err := setMachineConfig(ctx, bridge, acc.ID, machinebridge.ShareConfig{Enabled: true, LocalMCPs: []string{allowed.ID}}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{allowed.ID, private.ID} {
		select {
		case reply := <-replies:
			if reply.ID != id {
				t.Fatalf("reply ID = %s, want %s", reply.ID, id)
			}
			if id == allowed.ID {
				if reply.Error != nil || !strings.Contains(string(reply.Result), "through the bridge") {
					t.Fatalf("shared call failed: %+v %s", reply.Error, reply.Result)
				}
			} else if reply.Error == nil || reply.Error.Code != machinebridge.CodeAccessDenied {
				t.Fatalf("private MCP server was reachable: %+v", reply)
			}
		case <-ctx.Done():
			t.Fatal("device MCP call did not return")
		}
	}
}

func setMachineConfig(ctx context.Context, s *MachineBridgeSupervisor, workspace string, cfg machinebridge.ShareConfig) (machinebridge.BridgeStatus, error) {
	return s.EditConfig(ctx, workspace, func(current *machinebridge.ShareConfig) error {
		*current = cfg
		return nil
	})
}

func machineStatus(t *testing.T, bridge *MachineBridgeSupervisor, workspace string) machinebridge.BridgeStatus {
	t.Helper()
	status, err := bridge.Status(workspace)
	if err != nil {
		t.Fatal(err)
	}
	return status
}

func TestMachineBridgeServesOnlyPairedAccountsAcrossWorkspaceChanges(t *testing.T) {
	ctx := t.Context()
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	connectedCh := make(chan machinebridge.HelloRequest, 4)
	closedCh := make(chan struct{}, 4)
	pending := make(chan struct{}, 1)

	newMockCloud := func(orgID, orgName, token string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/.well-known/jaz-server":
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "mode": "cloud", "auth": "oidc"})
			case "/v1/auth/me":
				user := "u1"
				if r.Header.Get("Authorization") == "Bearer replacement" {
					user = "u2"
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"user_id": user, "org_id": orgID, "org_name": orgName, "email": "a@example.com", "display_name": "Alice", "role": "admin"})
			case "/v1/spaces":
				_ = json.NewEncoder(w).Encode(map[string]any{"spaces": []any{}})
			case "/v1/threads":
				_ = json.NewEncoder(w).Encode(map[string]any{"threads": []any{}})
			case "/v1/usage/events":
				_ = json.NewEncoder(w).Encode(map[string]any{"events": []any{}})
			case "/v1/models":
				_ = json.NewEncoder(w).Encode(map[string]any{"models": []any{}})
			case "/v1/machines":
				_ = json.NewEncoder(w).Encode(map[string]any{"machines": []any{}})
			case "/v1/usage/summary":
				_ = json.NewEncoder(w).Encode(map[string]any{})
			case "/v1/auth/logout":
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
			case "/v1/machines/connect":
				authHeader := r.Header.Get("Authorization")
				if authHeader != "Bearer "+token {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
				conn, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					return
				}
				defer func() {
					_ = conn.Close()
					select {
					case closedCh <- struct{}{}:
					default:
					}
				}()
				var frame machinebridge.Frame
				if err := conn.ReadJSON(&frame); err != nil || frame.Method != machinebridge.MethodHello {
					return
				}
				var hello machinebridge.HelloRequest
				if err := json.Unmarshal(frame.Params, &hello); err != nil {
					return
				}
				respBytes, _ := json.Marshal(machinebridge.HelloResponse{
					ProtocolVersion: machinebridge.CurrentProtocolVersion,
					Accepted:        true,
					Capabilities:    machinebridge.Capabilities{ACPProfiles: true, FileStaging: true, MaxStageBytes: 100 << 20},
				})
				_ = conn.WriteJSON(machinebridge.Frame{ID: frame.ID, Result: respBytes})
				connectedCh <- hello
				for {
					var request machinebridge.Frame
					if conn.ReadJSON(&request) != nil {
						return
					}
					var params struct {
						Profile  string `json:"profile_id"`
						Rejected int64  `json:"rejected_version"`
					}
					if request.Method != "acp.profile.resolve" || json.Unmarshal(request.Params, &params) != nil {
						t.Error("unexpected machine request")
						return
					}
					switch params.Profile {
					case "acp:codex":
						if params.Rejected != 0 && params.Rejected != 11 {
							t.Error("rejected credential version was lost")
						}
						if params.Rejected == 11 {
							pending <- struct{}{}
							continue
						}
						result := json.RawMessage(`{"profile_id":"acp:codex","agent":"codex","credential_kind":"oauth_bundle","version":11,"chatgpt":{"accessToken":"fake-access","chatgptAccountId":"` + orgID + `"}}`)
						_ = conn.WriteJSON(machinebridge.Frame{ID: request.ID, Result: result})
					case "acp:claude", "acp:antigravity":
						var version int64 = 4
						token := "fixture-access"
						if params.Rejected == version {
							version++
							token = "fixture-replacement"
						}
						agent := strings.TrimPrefix(params.Profile, "acp:")
						oauth := map[string]string{"access_token": token, "token_type": "Bearer", "expires_at": "2030-01-01T00:00:00Z"}
						if agent == "antigravity" {
							oauth["gcp_project"] = "fixture-project"
							oauth["gcp_location"] = "global"
						} else {
							oauth["account_id"] = "fixture-account"
						}
						result, _ := json.Marshal(map[string]any{"profile_id": params.Profile, "agent": agent, "credential_kind": "oauth_bundle", "version": version, "oauth": oauth})
						_ = conn.WriteJSON(machinebridge.Frame{ID: request.ID, Result: result})
					default:
						_ = conn.WriteJSON(machinebridge.Frame{ID: request.ID, Error: &machinebridge.RPCError{Code: machinebridge.CodeNotFound}})
					}
				}
			default:
				if strings.HasPrefix(r.URL.Path, "/v1/instructions/") {
					_ = json.NewEncoder(w).Encode(map[string]any{"body_md": "", "version": ""})
					return
				}
				http.NotFound(w, r)
			}
		}))
	}

	cloudA := newMockCloud("org-a", "Acme", "tok-a")
	defer cloudA.Close()
	cloudB := newMockCloud("org-b", "Beta", "tok-b")
	defer cloudB.Close()

	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	workspace := filepath.Clean(t.TempDir())
	if _, err := store.SaveSetting("machinebridge", "config", json.RawMessage(`{"enabled":true,"allow_exec":true,"local_mcps":["private"]}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveSetting("machinebridge", "device_id", json.RawMessage(`"legacy"`)); err != nil {
		t.Fatal(err)
	}
	cloud := cloudsync.New(store, nil)
	bridge := NewMachineBridgeSupervisor(cloud, store, nil)
	bridge.minBackoff = 20 * time.Millisecond
	bridge.maxBackoff = 100 * time.Millisecond

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	bridge.Start(runCtx)
	defer bridge.Stop(context.Background())

	stA, err := cloud.Connect(ctx, cloudsync.ConnectRequest{URL: cloudA.URL, Token: "tok-a"})
	if err != nil {
		t.Fatalf("Connect A: %v", err)
	}
	a := stA.ActiveWorkspaceID
	initial := machineStatus(t, bridge, a)
	if initial.Config.Enabled || initial.DeviceID == "legacy" || initial.Config.AllowExec || len(initial.Config.LocalMCPs) != 0 || len(initial.Config.Grants) != 0 {
		t.Fatalf("unowned settings leaked to account A: %+v", initial)
	}
	if _, err := setMachineConfig(ctx, bridge, a, machinebridge.ShareConfig{
		Enabled: true, AllowExec: true, LocalMCPs: []string{"a-mcp"},
		Grants: []machinebridge.FolderGrant{{RootPath: workspace, Mode: machinebridge.AccessReadOnly}},
	}); err != nil {
		t.Fatal(err)
	}
	helloA := waitSignal(t, connectedCh, "connect A")
	if helloA.DeviceID == "" || !helloA.Capabilities.FileStaging || len(helloA.FolderGrants) != 1 {
		t.Fatalf("unexpected hello A: %+v", helloA)
	}
	deviceID := helloA.DeviceID
	waitCondition(t, func() bool { return machineStatus(t, bridge, a).Connected }, "A ready")
	profile, err := bridge.ResolveACPProfile(ctx, stA.ActiveWorkspaceID, "acp:codex", 0)
	if err != nil || profile.ChatGPT == nil || profile.ChatGPT.AccountID != "org-a" || profile.Version != 11 {
		t.Fatalf("could not resolve the Codex profile over the paired socket: %v", err)
	}
	for _, agent := range []string{"claude", "antigravity"} {
		id := "acp:" + agent
		initial, err := bridge.ResolveACPProfile(ctx, stA.ActiveWorkspaceID, id, 0)
		if err != nil || initial.OAuth == nil || initial.OAuth.AccessToken != "fixture-access" || initial.Version != 4 {
			t.Fatalf("could not resolve the %s OAuth profile: %v", agent, err)
		}
		updated, err := bridge.ResolveACPProfile(ctx, stA.ActiveWorkspaceID, id, initial.Version)
		if err != nil || updated.OAuth == nil || updated.OAuth.AccessToken != "fixture-replacement" || updated.Version != 5 || updated.OAuth.ExpiresAt.Year() != 2030 {
			t.Fatalf("could not replace the rejected %s OAuth token: %v", agent, err)
		}
		if agent == "antigravity" && (updated.OAuth.GCPProject != "fixture-project" || updated.OAuth.GCPLocation != "global") {
			t.Fatal("the bridge dropped Antigravity project or location")
		}
		if agent == "claude" && updated.OAuth.AccountID != "fixture-account" {
			t.Fatal("the bridge dropped the Claude account ID")
		}
	}
	stB, err := cloud.Connect(ctx, cloudsync.ConnectRequest{URL: cloudB.URL, Token: "tok-b"})
	if err != nil {
		t.Fatal(err)
	}
	b := stB.ActiveWorkspaceID
	second := machineStatus(t, bridge, b)
	if second.DeviceID == deviceID || second.Config.Enabled || second.Config.AllowExec || len(second.Config.Grants)+len(second.Config.LocalMCPs) != 0 {
		t.Fatalf("A leaked its pairing to B: %+v", second)
	}
	if _, err := bridge.ResolveACPProfile(ctx, b, "acp:codex", 0); !errors.Is(err, machinebridge.ErrDeviceOffline) {
		t.Fatalf("unpaired account used credentials: %v", err)
	}
	if _, err := setMachineConfig(ctx, bridge, b, machinebridge.ShareConfig{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	helloB := waitSignal(t, connectedCh, "connect B")
	waitCondition(t, func() bool { return machineStatus(t, bridge, b).Connected }, "B ready")
	if _, err := cloud.SwitchWorkspace(ctx, cloudsync.LocalWorkspaceID); err != nil {
		t.Fatal(err)
	}
	for workspace, org := range map[string]string{a: "org-a", b: "org-b"} {
		profile, err := bridge.ResolveACPProfile(ctx, workspace, "acp:codex", 0)
		if err != nil || profile.ChatGPT == nil || profile.ChatGPT.AccountID != org {
			t.Fatalf("wrong credentials while viewing Local for %s: %v", org, err)
		}
	}
	if _, err := bridge.ResolveACPProfile(sessioncontext.WithWorkspaceID(ctx, b), a, "acp:codex", 0); !errors.Is(err, cloudsync.ErrWorkspaceChanged) {
		t.Fatalf("B resolved A credentials: %v", err)
	}
	if helloB.DeviceID != second.DeviceID || len(helloB.FolderGrants)+len(helloB.Capabilities.LocalMCPs) != 0 {
		t.Fatalf("unexpected hello B: %+v", helloB)
	}
	select {
	case <-closedCh:
		t.Fatal("switching workspaces disconnected a paired account")
	default:
	}
	resolveErr := make(chan error, 1)
	go func() {
		_, err := bridge.ResolveACPProfile(ctx, a, "acp:codex", 11)
		resolveErr <- err
	}()
	waitSignal(t, pending, "in-flight credential request for A")
	editing := make(chan struct{})
	resume := make(chan struct{})
	editErr := make(chan error, 1)
	go func() {
		_, err := bridge.EditConfig(ctx, b, func(*machinebridge.ShareConfig) error {
			close(editing)
			<-resume
			return nil
		})
		editErr <- err
	}()
	waitSignal(t, editing, "concurrent edit on B")
	logout := make(chan error, 1)
	go func() { logout <- cloud.Disconnect(ctx, a) }()
	select {
	case <-closedCh:
	case <-time.After(3 * time.Second):
		t.Error("a blocked edit on B kept the revoked socket for A online")
	}
	close(resume)
	if err := waitSignal(t, logout, "logout of A"); err != nil {
		t.Fatal(err)
	}
	if err := waitSignal(t, editErr, "edit on B"); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-resolveErr:
		if !errors.Is(err, cloudsync.ErrWorkspaceChanged) {
			t.Fatalf("pending credentials survived logout: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("credentials remained pending after logout")
	}
	if _, err := bridge.Status(a); !errors.Is(err, cloudsync.ErrNotConnected) {
		t.Fatalf("signed-out account exposed sharing status: %v", err)
	}
	if !machineStatus(t, bridge, b).Connected {
		t.Fatal("logging out of A disconnected B")
	}
	if _, err := setMachineConfig(ctx, bridge, b, machinebridge.ShareConfig{}); err != nil {
		t.Fatal(err)
	}
	waitSignal(t, closedCh, "pause B while viewing Local")
	if _, err := bridge.ResolveACPProfile(ctx, b, "acp:codex", 0); !errors.Is(err, machinebridge.ErrDeviceOffline) {
		t.Fatalf("paused pairing retained credentials: %v", err)
	}
	if _, err := cloud.Connect(ctx, cloudsync.ConnectRequest{URL: cloudA.URL, Token: "tok-a"}); err != nil {
		t.Fatal(err)
	}
	waitSignal(t, connectedCh, "reauthenticated A")
	reloaded := machineStatus(t, bridge, a)
	if reloaded.DeviceID != deviceID || len(reloaded.Config.Grants) != 1 || reloaded.Config.Grants[0].RootPath != workspace {
		t.Fatalf("A lost its own grants: %+v", reloaded)
	}
	replacement, err := cloud.Connect(ctx, cloudsync.ConnectRequest{URL: cloudA.URL, Token: "replacement"})
	if err != nil {
		t.Fatal(err)
	}
	waitSignal(t, closedCh, "account replacement in A's organization")
	other := machineStatus(t, bridge, replacement.ActiveWorkspaceID)
	if other.DeviceID == deviceID || other.Config.Enabled || len(other.Config.Grants)+len(other.Config.LocalMCPs) != 0 {
		t.Fatalf("new user inherited the previous owner's device: %+v", other)
	}
	if _, err := bridge.ResolveACPProfile(ctx, a, "acp:codex", 0); !errors.Is(err, machinebridge.ErrDeviceOffline) {
		t.Fatalf("replaced account retained credentials: %v", err)
	}
}

func testMachineSocket(t *testing.T, token string, connected chan<- machinebridge.HelloRequest, closed chan<- struct{}) http.HandlerFunc {
	upgrader := websocket.Upgrader{}
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.URL.Path == "/v1/auth/me" {
			_, _ = w.Write([]byte(`{"user_id":"user","org_id":"org"}`))
			return
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		var frame machinebridge.Frame
		var hello machinebridge.HelloRequest
		if conn.ReadJSON(&frame) != nil || frame.Method != machinebridge.MethodHello || json.Unmarshal(frame.Params, &hello) != nil {
			t.Error("missing bridge hello")
			return
		}
		result, _ := json.Marshal(machinebridge.NegotiateHello(hello, machinebridge.CurrentProtocolVersion, machinebridge.Capabilities{FileStaging: true, LocalExec: true}))
		if err := conn.WriteJSON(machinebridge.Frame{ID: frame.ID, Result: result}); err != nil {
			t.Error(err)
			return
		}
		connected <- hello
		_, _, _ = conn.ReadMessage()
		closed <- struct{}{}
	}
}

func TestMachineBridgeRenewsAndRevokesInactiveAccount(t *testing.T) {
	t.Run("revoked", func(t *testing.T) { testInactiveMachineRefresh(t, false) })
	t.Run("wrong owner", func(t *testing.T) { testInactiveMachineRefresh(t, true) })
}

func testInactiveMachineRefresh(t *testing.T, wrongOwner bool) {
	closed := make(chan struct{}, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/machines/connect", testMachineSocket(t, "renewed", make(chan machinebridge.HelloRequest, 1), closed))
	mux.HandleFunc("/v1/auth/me", func(w http.ResponseWriter, r *http.Request) {
		switch r.Header.Get("Authorization") {
		case "Bearer unexpected":
			_, _ = w.Write([]byte(`{"user_id":"stranger","org_id":"org"}`))
		case "Bearer expired", "Bearer renewed":
			_, _ = w.Write([]byte(`{"user_id":"owner","org_id":"org"}`))
		default:
			t.Errorf("identity check used the wrong token")
		}
	})
	mux.HandleFunc("/v1/auth/refresh", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Token string `json:"refresh_token"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		if body.Token != "refresh" {
			if wrongOwner {
				_, _ = w.Write([]byte(`{"token":"unexpected","refresh_token":"foreign"}`))
			} else {
				w.WriteHeader(http.StatusUnauthorized)
			}
			return
		}
		_, _ = w.Write([]byte(`{"token":"renewed","refresh_token":"revoked","user":{"user_id":"owner","org_id":"org"}}`))
	})
	hub := httptest.NewServer(mux)
	defer hub.Close()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	acc := storage.CloudAccount{ID: "workspace", BaseURL: hub.URL, UserID: "owner", OrgID: "org", Token: "expired", RefreshToken: "refresh"}
	if err := store.ApplyCloudWorkspaceChange(t.Context(), storage.CloudWorkspaceChange{SignIn: &acc, ActiveID: cloudsync.LocalWorkspaceID}); err != nil {
		t.Fatal(err)
	}
	cloud := cloudsync.New(store, nil)
	bridge := NewMachineBridgeSupervisor(cloud, store, nil)
	initial, err := setMachineConfig(t.Context(), bridge, acc.ID, machinebridge.ShareConfig{Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	bridge.Start(t.Context())
	defer bridge.Stop(context.Background())
	waitCondition(t, func() bool {
		status, err := bridge.Status(acc.ID)
		if err != nil && !errors.Is(err, cloudsync.ErrWorkspaceChanged) {
			t.Fatal(err)
		}
		return err == nil && status.Connected
	}, "renewed socket while viewing Local")
	if machineStatus(t, bridge, acc.ID).DeviceID != initial.DeviceID || cloud.ActiveWorkspaceID() != cloudsync.LocalWorkspaceID {
		t.Fatal("refresh changed the device or active workspace")
	}
	if _, err := cloud.RefreshAccountToken(t.Context(), acc.ID, "renewed"); err == nil {
		t.Fatal("revoked refresh token was accepted")
	}
	waitSignal(t, closed, "revoked credentials closed paired socket")
	if _, err := bridge.Status(acc.ID); !errors.Is(err, cloudsync.ErrNotConnected) {
		t.Fatalf("expired account retained access to sharing: %v", err)
	}
}

func TestMachineBridgeChecksRestoredIdentityAndRevokesMismatchedOwner(t *testing.T) {
	closed := make(chan struct{}, 1)
	var matches atomic.Bool
	hello := make(chan machinebridge.HelloRequest, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/machines/connect", testMachineSocket(t, "token", hello, closed))
	mux.HandleFunc("/v1/auth/me", func(w http.ResponseWriter, r *http.Request) {
		if matches.Load() {
			_, _ = w.Write([]byte(`{"user_id":"owner","org_id":"org"}`))
			return
		}
		_, _ = w.Write([]byte(`{"user_id":"other","org_id":"org"}`))
	})
	hub := httptest.NewServer(mux)
	defer hub.Close()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	acc := storage.CloudAccount{ID: "ws", UserID: "owner", OrgID: "org", BaseURL: hub.URL, Token: "token"}
	if err := store.ApplyCloudWorkspaceChange(t.Context(), storage.CloudWorkspaceChange{SignIn: &acc, ActiveID: cloudsync.LocalWorkspaceID}); err != nil {
		t.Fatal(err)
	}
	cloud := cloudsync.New(store, nil)
	bridge := NewMachineBridgeSupervisor(cloud, store, nil)
	if _, err := setMachineConfig(t.Context(), bridge, acc.ID, machinebridge.ShareConfig{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	bridge.minBackoff = 20 * time.Millisecond
	bridge.maxBackoff = 100 * time.Millisecond
	bridge.Start(t.Context())
	defer bridge.Stop(context.Background())
	waitCondition(t, func() bool {
		status := machineStatus(t, bridge, acc.ID)
		return status.Connected || status.LastError != ""
	}, "restored credential validation")
	if machineStatus(t, bridge, acc.ID).Connected || len(hello) > 0 {
		t.Fatal("wrong owner received device identity and grants before validation")
	}
	matches.Store(true)
	waitSignal(t, hello, "owner verified while viewing Local")
	if _, err := cloud.SwitchWorkspace(t.Context(), acc.ID); err != nil {
		t.Fatal(err)
	}
	matches.Store(false)
	if _, err := cloud.SyncNow(t.Context()); err == nil {
		t.Fatal("sync accepted another user")
	}
	if _, err := bridge.Status(acc.ID); !errors.Is(err, cloudsync.ErrNotConnected) {
		t.Fatalf("sync left mismatched credentials online: %v", err)
	}
	waitSignal(t, closed, "identity mismatch closed socket")
}

func TestMachineBridgeSupervisorLiveConfigUpdatesAndPersistence(t *testing.T) {
	ctx := t.Context()
	connectedCh := make(chan machinebridge.HelloRequest, 8)
	closedCh := make(chan struct{}, 8)
	mockCloud := httptest.NewServer(testMachineSocket(t, "tok-live", connectedCh, closedCh))
	defer mockCloud.Close()

	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	workspace := filepath.Clean(t.TempDir())
	folderA := filepath.Join(t.TempDir(), "Alpha Repo")
	folderB := filepath.Join(t.TempDir(), "Beta Repo")
	for _, dir := range []string{folderA, folderB} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	acc := storage.CloudAccount{ID: "ws", BaseURL: mockCloud.URL, UserID: "user", OrgID: "org", Token: "tok-live"}
	if err := store.ApplyCloudWorkspaceChange(ctx, storage.CloudWorkspaceChange{SignIn: &acc, ActiveID: acc.ID}); err != nil {
		t.Fatal(err)
	}
	cloud := cloudsync.New(store, nil)
	bridge := NewMachineBridgeSupervisor(cloud, store, nil)
	bridge.minBackoff = 20 * time.Millisecond
	bridge.maxBackoff = 100 * time.Millisecond

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	bridge.Start(runCtx)
	defer bridge.Stop(context.Background())

	account := cloud.ActiveWorkspaceID()
	if _, err := setMachineConfig(ctx, bridge, account, machinebridge.ShareConfig{Enabled: true, Grants: []machinebridge.FolderGrant{{RootPath: workspace, Mode: machinebridge.AccessReadWrite}}}); err != nil {
		t.Fatal(err)
	}
	waitSignal(t, connectedCh, "initial connect")
	waitCondition(t, func() bool { return machineStatus(t, bridge, account).Connected }, "bridge status connected")

	initial := machineStatus(t, bridge, account)
	if !initial.Config.Enabled || initial.Config.AllowExec || len(initial.Config.Grants) != 1 || initial.CloudURL != mockCloud.URL || initial.LastConnectedAt == nil {
		t.Fatalf("unexpected initial status: %+v", initial)
	}

	updated, err := setMachineConfig(ctx, bridge, account, machinebridge.ShareConfig{
		Enabled:     true,
		DisplayName: "Studio Mac",
		AllowExec:   true,
		Grants: []machinebridge.FolderGrant{
			{RootPath: folderA, Mode: machinebridge.AccessReadOnly},
			{ID: "beta", RootPath: folderB, Mode: machinebridge.AccessReadWriteDelete},
		},
	})
	if err != nil {
		t.Fatalf("UpdateConfig: %v", err)
	}
	if updated.Config.DisplayName != "Studio Mac" || !updated.Config.AllowExec || len(updated.Config.Grants) != 2 || updated.Config.Grants[0].ID != "alpha-repo" {
		t.Fatalf("unexpected updated status: %+v", updated)
	}
	waitSignal(t, closedCh, "disconnect before config reconnect")
	updatedHello := waitSignal(t, connectedCh, "reconnect with updated config")
	waitCondition(t, func() bool { return machineStatus(t, bridge, account).Connected }, "reconnected status")

	if updatedHello.DisplayName != "Studio Mac" || updatedHello.Capabilities.LocalExec != (runtime.GOOS == "darwin") || !updatedHello.Capabilities.FileStaging || len(updatedHello.FolderGrants) != 2 {
		t.Fatalf("unexpected hello after config update: %+v", updatedHello)
	}

	if _, err := setMachineConfig(ctx, bridge, account, updated.Config); err != nil {
		t.Fatalf("no-op UpdateConfig: %v", err)
	}
	select {
	case <-closedCh:
		t.Fatal("no-op config update unexpectedly disconnected bridge")
	case <-time.After(120 * time.Millisecond):
	}

	if _, err := setMachineConfig(ctx, bridge, account, machinebridge.ShareConfig{
		Enabled: true,
		Grants:  []machinebridge.FolderGrant{{ID: "bad", RootPath: filepath.Join(workspace, "missing"), Mode: machinebridge.AccessReadOnly}},
	}); !errors.Is(err, machinebridge.ErrInvalidRequest) {
		t.Fatalf("expected ErrInvalidRequest for missing path, got %v", err)
	}
	if !machineStatus(t, bridge, account).Connected {
		t.Fatal("invalid update should not drop live connection")
	}

	if err := os.Rename(folderA, folderA+"-moved"); err != nil {
		t.Fatal(err)
	}
	cfg := updated.Config
	cfg.AllowExec = false
	saved, err := setMachineConfig(ctx, bridge, account, cfg)
	if err != nil || len(saved.Config.Grants) != 2 || len(saved.MissingFolders) != 1 || saved.MissingFolders[0] != folderA {
		t.Fatalf("editing a different setting lost a share: %+v, %v", saved, err)
	}
	waitSignal(t, closedCh, "disconnect after moving a share")
	available := waitSignal(t, connectedCh, "reconnect with remaining share").FolderGrants
	if len(available) != 1 || available[0].ID != "beta" {
		t.Fatalf("advertised shares after moving a folder: %+v", available)
	}

	if err := os.Rename(folderA+"-moved", folderA); err != nil {
		t.Fatal(err)
	}
	if _, err := setMachineConfig(ctx, bridge, account, saved.Config); err != nil {
		t.Fatal(err)
	}
	waitSignal(t, closedCh, "disconnect after restoring a share")
	restored := waitSignal(t, connectedCh, "reconnect with restored share").FolderGrants
	if len(restored) != 2 {
		t.Fatalf("advertised shares after restoring a folder: %+v", restored)
	}

	emptyStatus, err := setMachineConfig(ctx, bridge, account, machinebridge.ShareConfig{
		Enabled:     true,
		DisplayName: "Studio Mac",
		AllowExec:   false,
		Grants:      []machinebridge.FolderGrant{},
	})
	if err != nil {
		t.Fatalf("empty grants UpdateConfig: %v", err)
	}
	if len(emptyStatus.Config.Grants) != 0 {
		t.Fatalf("expected empty grants, got %+v", emptyStatus.Config.Grants)
	}
	waitSignal(t, closedCh, "disconnect for empty grants")
	emptyHello := waitSignal(t, connectedCh, "reconnect with empty grants")
	if len(emptyHello.FolderGrants) != 0 || emptyHello.Capabilities.LocalExec {
		t.Fatalf("expected 0 grants and LocalExec=false, got %+v", emptyHello)
	}

	paused, err := setMachineConfig(ctx, bridge, account, machinebridge.ShareConfig{
		Enabled:     false,
		DisplayName: "Studio Mac",
		AllowExec:   false,
		Grants:      []machinebridge.FolderGrant{},
	})
	if err != nil {
		t.Fatalf("disable UpdateConfig: %v", err)
	}
	waitSignal(t, closedCh, "disconnect on disable")
	if paused.Connected || paused.Config.Enabled {
		t.Fatalf("expected paused disconnected status, got %+v", paused)
	}

	bridge.Stop(context.Background())
	restarted := NewMachineBridgeSupervisor(cloud, store, nil)
	restarted.minBackoff = 20 * time.Millisecond
	restarted.maxBackoff = 100 * time.Millisecond
	restarted.Start(runCtx)
	defer restarted.Stop(context.Background())

	select {
	case <-connectedCh:
		t.Fatal("disabled bridge unexpectedly connected on restart")
	case <-time.After(150 * time.Millisecond):
	}
	st := machineStatus(t, restarted, account)
	if st.DeviceID != initial.DeviceID || st.Config.Enabled || st.Config.DisplayName != "Studio Mac" || len(st.Config.Grants) != 0 {
		t.Fatalf("unexpected persisted status after restart: %+v", st)
	}
}

func waitSignal[T any](t *testing.T, ch <-chan T, label string) T {
	t.Helper()
	select {
	case value := <-ch:
		return value
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for %s", label)
		var zero T
		return zero
	}
}

func waitCondition(t *testing.T, cond func() bool, label string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", label)
}
