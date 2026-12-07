package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/browsercontrol"
	browserapi "github.com/gluonfield/jaz/backend/internal/httpapi/browser"
	"github.com/gluonfield/jaz/backend/internal/settings"
	sqlite "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gorilla/websocket"
)

func TestPackagedBrowserOriginPreservesAuthentication(t *testing.T) {
	store, err := sqlite.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if _, err := settings.SaveBrowserSettings(store, settings.BrowserSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	const token = "jaz_desktop-bearer"
	backend := browsercontrol.NewDesktopBackend()
	defer backend.Close()
	srv := httptest.NewServer((&Server{
		Store: store, AuthKey: token,
		Routes: Routes{{Pattern: "GET /v1/browser/desktop", Handler: browserapi.DesktopHandler{Backend: backend, Store: store}}},
	}).Handler())
	defer srv.Close()
	for _, test := range []struct {
		name   string
		origin string
		token  string
		status int
	}{
		{"packaged desktop", "file://", token, http.StatusSwitchingProtocols},
		{"missing credential", "file://", "", http.StatusUnauthorized},
		{"invalid credential", "file://", "invalid", http.StatusUnauthorized},
		{"null origin rejected", "null", token, http.StatusForbidden},
		{"untrusted website", "https://untrusted.example", token, http.StatusForbidden},
		{"file host", "file://untrusted.example", token, http.StatusForbidden},
	} {
		t.Run(test.name, func(t *testing.T) {
			dialer := websocket.Dialer{Subprotocols: []string{"jaz", "jaz-auth." + test.token}}
			conn, response, err := dialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/v1/browser/desktop", http.Header{"Origin": {test.origin}})
			if conn != nil {
				defer conn.Close()
			}
			if response == nil {
				t.Fatalf("no upgrade response: %v", err)
			}
			defer response.Body.Close()
			if response.StatusCode != test.status || (test.status == http.StatusSwitchingProtocols && err != nil) {
				t.Fatalf("upgrade status=%d want=%d: %v", response.StatusCode, test.status, err)
			}
		})
	}
}
