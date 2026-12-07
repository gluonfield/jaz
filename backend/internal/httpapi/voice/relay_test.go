package voice_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	voiceapi "github.com/gluonfield/jaz/backend/internal/httpapi/voice"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/voice/live"
	"github.com/gorilla/websocket"
)

type relayFixture struct {
	server    *httptest.Server
	token     string
	session   string
	callEnded chan struct{}
}

type hostFrame struct {
	ID     int64              `json:"id"`
	Method string             `json:"method"`
	Params live.ClaudeCommand `json:"params"`
	Wire   string             `json:"-"`
}

type phoneFrame struct {
	ID    string          `json:"id"`
	Type  string          `json:"type"`
	Data  string          `json:"data"`
	Value json.RawMessage `json:"value"`
	Error string          `json:"error"`
}

func newRelayFixture(t *testing.T) *relayFixture {
	t.Helper()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	fixture := &relayFixture{callEnded: make(chan struct{}, 16), token: "fixture-owner"}
	session, err := store.CreateSession(storage.CreateSession{Title: "Voice fixture"})
	if err != nil {
		t.Fatal(err)
	}
	fixture.session = session.ID
	service := live.NewService(store, func(string) (live.Credential, error) {
		return live.Credential{}, errors.New("fixture has no OpenAI credentials")
	}, nil)
	if _, err := service.SaveSettings(live.Settings{Agent: "claude", Provider: "claude", Voice: "buttery"}); err != nil {
		t.Fatal(err)
	}
	handler := voiceapi.NewRelayHandler(store, service, live.NewDesktopRelay())
	fixture.server = httptest.NewServer((&server.Server{Store: store, AuthKey: fixture.token, Routes: server.Routes{
		{Pattern: "GET /v1/voice/desktop", Handler: http.HandlerFunc(handler.Desktop)},
		{Pattern: "GET /v1/voice/claude/status", Handler: http.HandlerFunc(handler.Status)},
		{Pattern: "GET /v1/sessions/{session}/voice/claude", Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			handler.Call(w, r)
			fixture.callEnded <- struct{}{}
		})},
	}}).Handler())
	t.Cleanup(fixture.server.Close)
	return fixture
}

func (f *relayFixture) dial(t *testing.T, path, platform string) *websocket.Conn {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	header := http.Header{"Authorization": {"Bearer " + f.token}}
	if platform != "" {
		header.Set("X-Jaz-Client-Platform", platform)
	}
	for {
		connection, response, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(f.server.URL, "http")+path, header)
		if err != nil {
			status := 0
			if response != nil {
				status = response.StatusCode
				response.Body.Close()
			}
			if status == http.StatusServiceUnavailable && time.Now().Before(deadline) {
				time.Sleep(10 * time.Millisecond)
				continue
			}
			t.Fatalf("dial %s: status %d, %v", path, status, err)
		}
		t.Cleanup(func() { _ = connection.Close() })
		return connection
	}
}

func readPhone(t *testing.T, connection *websocket.Conn) phoneFrame {
	t.Helper()
	_ = connection.SetReadDeadline(time.Now().Add(2 * time.Second))
	var frame phoneFrame
	if err := connection.ReadJSON(&frame); err != nil {
		t.Fatal(err)
	}
	return frame
}

func waitHost(t *testing.T, requests <-chan hostFrame, kind string) hostFrame {
	t.Helper()
	select {
	case frame := <-requests:
		if frame.Params.Type != kind {
			t.Fatalf("host got %s, want %s", frame.Params.Type, kind)
		}
		return frame
	case <-time.After(2 * time.Second):
		t.Fatalf("host did not receive %s", kind)
		return hostFrame{}
	}
}

func TestClaudeRelayUsesAuthenticatedDesktopAndIsolatesOwnedCalls(t *testing.T) {
	f := newRelayFixture(t)
	host := f.dial(t, "/v1/voice/desktop", "desktop")
	var writeMu sync.Mutex
	writeHost := func(value any) {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = host.WriteJSON(value)
	}
	requests := make(chan hostFrame, 32)
	go func() {
		for {
			var frame hostFrame
			_, data, err := host.ReadMessage()
			if err != nil || json.Unmarshal(data, &frame) != nil {
				return
			}
			frame.Wire = string(data)
			requests <- frame
			value := any(nil)
			if frame.Params.Type == "start" {
				value = "v=0\r\nfixture-answer"
			} else if frame.Params.Type == "status" {
				value = live.ClaudeStatus{Available: true}
			}
			writeHost(map[string]any{"id": frame.ID, "result": value})
		}
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, f.server.URL+"/v1/voice/claude/status", nil)
	request.Header.Set("Authorization", "Bearer "+f.token)
	for {
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		var status live.ClaudeStatus
		_ = json.NewDecoder(response.Body).Decode(&status)
		response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("desktop status = %d %#v", response.StatusCode, status)
		}
		if status.Available {
			break
		}
	}
	waitHost(t, requests, "status")
	path := "/v1/sessions/" + f.session + "/voice/claude"
	a := f.dial(t, path, "mobile")
	b := f.dial(t, path, "mobile")
	start := func(connection *websocket.Conn) hostFrame {
		t.Helper()
		_ = connection.WriteJSON(map[string]any{"id": "start", "command": map[string]any{"type": "start", "id": "caller-chosen-id", "options": map[string]string{"sdp": "v=0\r\noffer", "context": "Raw mobile chat context", "voice": "untrusted"}}})
		command := waitHost(t, requests, "start")
		if command.Method != "Claude.voice" || command.Params.ID == "caller-chosen-id" || command.Params.Options.Voice != "buttery" || !strings.HasPrefix(command.Params.Options.Context, "## Identity\n- Your name is Jaz.") || !strings.HasSuffix(command.Params.Options.Context, "Raw mobile chat context") {
			t.Fatalf("noncanonical start reached desktop: %#v", command)
		}
		frame := readPhone(t, connection)
		if frame.ID != "start" || string(frame.Value) != `"v=0\r\nfixture-answer"` || frame.Error != "" {
			t.Fatalf("start response=%#v", frame)
		}
		return command
	}
	callA := start(a)
	callB := start(b)
	if callA.Params.ID == callB.Params.ID {
		t.Fatal("mobile sockets share a provider call identity")
	}
	event := func(id, data string) {
		writeHost(map[string]any{"method": "Claude.voiceEvent", "params": map[string]string{"id": id, "data": data}})
	}
	event(callA.Params.ID, `{"type":"message_complete","text":"only A"}`)
	event(callB.Params.ID, `{"type":"message_complete","text":"only B"}`)
	if frame := readPhone(t, a); frame.Type != "event" || !strings.Contains(frame.Data, "only A") {
		t.Fatalf("call A event=%#v", frame)
	}
	if frame := readPhone(t, b); frame.Type != "event" || !strings.Contains(frame.Data, "only B") {
		t.Fatalf("call B received another call's event: %#v", frame)
	}
	_ = b.WriteJSON(map[string]any{"id": "result", "command": map[string]any{"type": "result", "id": callA.Params.ID, "toolUseId": "tool-b", "text": "Accepted", "isError": false}})
	command := waitHost(t, requests, "result")
	if command.Params.ID != callB.Params.ID || command.Params.ToolUseID != "tool-b" || !strings.Contains(command.Wire, `"isError":false`) {
		t.Fatalf("caller could select another provider call: %#v", command)
	}
	if frame := readPhone(t, b); frame.ID != "result" || frame.Error != "" {
		t.Fatalf("tool result response=%#v", frame)
	}
	a.Close()
	if frame := waitHost(t, requests, "close"); frame.Params.ID != callA.Params.ID {
		t.Fatalf("closing A closed another call: %#v", frame)
	}
	event(callB.Params.ID, `{"type":"message_complete","text":"B survives A close"}`)
	if frame := readPhone(t, b); !strings.Contains(frame.Data, "B survives") {
		t.Fatalf("other mobile call was interrupted: %#v", frame)
	}
	host.Close()
	if frame := readPhone(t, b); frame.Type != "event" || !strings.Contains(frame.Data, "jaz_disconnected") {
		t.Fatalf("host disconnect was not surfaced: %#v", frame)
	}
}

func TestClaudeRelayRejectsUnauthenticatedAndUntrustedHosts(t *testing.T) {
	f := newRelayFixture(t)
	for _, test := range []struct {
		name       string
		path       string
		token      string
		platform   string
		host       string
		remoteAddr string
		forwarded  string
		status     int
	}{
		{"unauthenticated desktop", "/v1/voice/desktop", "", "desktop", "127.0.0.1:5299", "127.0.0.1:4321", "", http.StatusUnauthorized},
		{"remote omitted platform", "/v1/voice/desktop", f.token, "", "127.0.0.1:5299", "203.0.113.10:4321", "", http.StatusForbidden},
		{"remote spoofed desktop header", "/v1/voice/desktop", f.token, "desktop", "127.0.0.1:5299", "203.0.113.10:4321", "", http.StatusForbidden},
		{"remote mobile header", "/v1/voice/desktop", f.token, "mobile", "127.0.0.1:5299", "203.0.113.10:4321", "", http.StatusForbidden},
		{"loopback forwarded spoofed desktop", "/v1/voice/desktop", f.token, "desktop", "127.0.0.1:5299", "127.0.0.1:4321", "203.0.113.10", http.StatusForbidden},
		{"loopback non-local host spoofed desktop", "/v1/voice/desktop", f.token, "desktop", "jaz.example.com", "127.0.0.1:4321", "", http.StatusForbidden},
		{"unauthenticated mobile call", "/v1/sessions/" + f.session + "/voice/claude", "", "mobile", "jaz.example.com", "203.0.113.10:4321", "", http.StatusUnauthorized},
		{"missing session mobile call", "/v1/sessions/missing/voice/claude", f.token, "mobile", "jaz.example.com", "203.0.113.10:4321", "", http.StatusNotFound},
		{"no desktop connected", "/v1/sessions/" + f.session + "/voice/claude", f.token, "mobile", "jaz.example.com", "203.0.113.10:4321", "", http.StatusServiceUnavailable},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, test.path, nil)
			request.Host = test.host
			request.RemoteAddr = test.remoteAddr
			if test.token != "" {
				request.Header.Set("Authorization", "Bearer "+test.token)
			}
			if test.platform != "" {
				request.Header.Set("X-Jaz-Client-Platform", test.platform)
			}
			if test.forwarded != "" {
				request.Header.Set("X-Forwarded-For", test.forwarded)
			}
			result := httptest.NewRecorder()
			f.server.Config.Handler.ServeHTTP(result, request)
			if result.Code != test.status {
				t.Fatalf("%s status=%d, want %d", test.path, result.Code, test.status)
			}
		})
	}
}

func TestClaudeRelayDisconnectDuringSetupReleasesOnlyItsCall(t *testing.T) {
	for _, closed := range []string{"mobile", "desktop", "invalid answer"} {
		t.Run(closed, func(t *testing.T) {
			f := newRelayFixture(t)
			host := f.dial(t, "/v1/voice/desktop", "desktop")
			requests := make(chan hostFrame, 4)
			go func() {
				for {
					var frame hostFrame
					if host.ReadJSON(&frame) != nil {
						return
					}
					requests <- frame
					if frame.Params.Type == "close" {
						_ = host.WriteJSON(map[string]any{"id": frame.ID, "result": nil})
					} else if closed == "invalid answer" {
						_ = host.WriteJSON(map[string]any{"id": frame.ID, "result": "not SDP"})
					}
				}
			}()
			phone := f.dial(t, "/v1/sessions/"+f.session+"/voice/claude", "mobile")
			_ = phone.WriteJSON(map[string]any{"id": "start", "command": map[string]any{"type": "start", "options": map[string]string{"sdp": "v=0\r\noffer", "context": "Mobile context"}}})
			start := waitHost(t, requests, "start")
			if closed == "mobile" {
				phone.Close()
			} else if closed == "desktop" {
				host.Close()
				frame := readPhone(t, phone)
				if !strings.Contains(frame.Data, "jaz_disconnected") && !strings.Contains(frame.Error, "Jaz Desktop") {
					t.Fatalf("lost host did not fail setup: %#v", frame)
				}
				return
			} else {
				frame := readPhone(t, phone)
				if !strings.Contains(frame.Error, "invalid voice connection answer") || len(frame.Value) != 0 {
					t.Fatalf("invalid SDP was forwarded: %#v", frame)
				}
			}
			if frame := waitHost(t, requests, "close"); frame.Params.ID != start.Params.ID {
				t.Fatalf("setup cleanup closed another call: %#v", frame)
			}
		})
	}
}

func TestClaudeRelayKeepsFirstDesktopUntilItDisconnects(t *testing.T) {
	f := newRelayFixture(t)
	serveHost := func(host *websocket.Conn, answer string) <-chan hostFrame {
		commands := make(chan hostFrame, 8)
		go func() {
			for {
				var frame hostFrame
				if host.ReadJSON(&frame) != nil {
					return
				}
				commands <- frame
				var result any
				if frame.Params.Type == "start" {
					result = answer
				}
				_ = host.WriteJSON(map[string]any{"id": frame.ID, "result": result})
			}
		}()
		return commands
	}
	startPhone := func() *websocket.Conn {
		t.Helper()
		phone := f.dial(t, "/v1/sessions/"+f.session+"/voice/claude", "mobile")
		_ = phone.WriteJSON(map[string]any{"id": "start", "command": map[string]any{"type": "start", "options": map[string]string{"sdp": "v=0\r\noffer", "context": "Raw mobile context"}}})
		return phone
	}
	first := f.dial(t, "/v1/voice/desktop", "desktop")
	firstCommands := serveHost(first, "v=0\r\nfirst-desktop")
	phone := startPhone()
	waitHost(t, firstCommands, "start")
	if frame := readPhone(t, phone); string(frame.Value) != `"v=0\r\nfirst-desktop"` {
		t.Fatalf("first desktop did not own the call: %#v", frame)
	}
	second := f.dial(t, "/v1/voice/desktop", "desktop")
	_ = second.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _, err := second.ReadMessage()
	var rejected *websocket.CloseError
	if !errors.As(err, &rejected) || rejected.Code != websocket.ClosePolicyViolation || !strings.Contains(rejected.Text, "Another Jaz Desktop") {
		t.Fatalf("second desktop was not explicitly rejected: %v", err)
	}
	_ = phone.WriteJSON(map[string]any{"id": "send", "command": map[string]any{"type": "send", "data": `{"type":"observation"}`}})
	waitHost(t, firstCommands, "send")
	if frame := readPhone(t, phone); frame.ID != "send" || frame.Error != "" {
		t.Fatalf("rejected candidate disturbed the active call: %#v", frame)
	}
	first.Close()
	if frame := readPhone(t, phone); !strings.Contains(frame.Data, "jaz_disconnected") {
		t.Fatalf("first desktop disconnect did not end its call: %#v", frame)
	}
	replacement := f.dial(t, "/v1/voice/desktop", "desktop")
	replacementCommands := serveHost(replacement, "v=0\r\nreplacement-desktop")
	replacementPhone := startPhone()
	waitHost(t, replacementCommands, "start")
	if frame := readPhone(t, replacementPhone); string(frame.Value) != `"v=0\r\nreplacement-desktop"` {
		t.Fatalf("released desktop slot could not be adopted: %#v", frame)
	}
}

func TestClaudeRelayExplicitEndClosesProviderOnce(t *testing.T) {
	f := newRelayFixture(t)
	host := f.dial(t, "/v1/voice/desktop", "desktop")
	commands := make(chan hostFrame, 8)
	go func() {
		for {
			var frame hostFrame
			if host.ReadJSON(&frame) != nil {
				return
			}
			commands <- frame
			var result any
			switch frame.Params.Type {
			case "start":
				result = "v=0\r\nanswer"
			case "status":
				result = live.ClaudeStatus{Available: true}
			}
			_ = host.WriteJSON(map[string]any{"id": frame.ID, "result": result})
		}
	}()
	phone := f.dial(t, "/v1/sessions/"+f.session+"/voice/claude", "mobile")
	_ = phone.WriteJSON(map[string]any{"id": "start", "command": map[string]any{"type": "start", "options": map[string]string{"sdp": "v=0\r\noffer", "context": "Raw context"}}})
	start := waitHost(t, commands, "start")
	if frame := readPhone(t, phone); frame.Error != "" {
		t.Fatalf("start failed: %#v", frame)
	}
	_ = phone.WriteJSON(map[string]any{"id": "end", "command": map[string]string{"type": "close"}})
	if frame := readPhone(t, phone); frame.ID != "end" || frame.Error != "" {
		t.Fatalf("end was not acknowledged: %#v", frame)
	}
	select {
	case <-f.callEnded:
	case <-time.After(2 * time.Second):
		t.Fatal("end did not release the request and provider call")
	}
	if close := waitHost(t, commands, "close"); close.Params.ID != start.Params.ID {
		t.Fatalf("end released the wrong call: %#v", close)
	}
	request, _ := http.NewRequest(http.MethodGet, f.server.URL+"/v1/voice/claude/status", nil)
	request.Header.Set("Authorization", "Bearer "+f.token)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	waitHost(t, commands, "status")
}
