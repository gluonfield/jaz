package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
)

func TestAuthMiddlewareKeepsHealthPublic(t *testing.T) {
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "secret"}).Handler().ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/health", nil))
	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	var body struct {
		OK           bool `json:"ok"`
		AuthRequired bool `json:"auth_required"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || !body.AuthRequired {
		t.Fatalf("health = %#v", body)
	}
}

func TestAuthMiddlewareKeepsWellKnownDiscoveryPublic(t *testing.T) {
	for _, tc := range []struct {
		name     string
		authKey  string
		wantAuth string
	}{
		{"with auth key", "secret", "bearer"},
		{"without auth key", "", "none"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res := httptest.NewRecorder()
			(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: tc.authKey}).Handler().ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/.well-known/jaz-server", nil))
			if res.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
			}
			var body serverDiscoveryResponse
			if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if !body.OK || body.Mode != "local" || body.Auth != tc.wantAuth || !body.Capabilities.SessionFileRead {
				t.Fatalf("discovery = %#v, want auth=%q", body, tc.wantAuth)
			}
		})
	}
}

func TestAuthMiddlewareRejectsMissingKey(t *testing.T) {
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "secret"}).Handler().ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/v1/auth/check", nil))
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
}

func TestAuthMiddlewareAcceptsBearerKeyAndIssuesResourceTicket(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/v1/auth/check", nil)
	req.Header.Set("Authorization", "Bearer secret")
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "secret"}).Handler().ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	var body struct {
		OK             bool            `json:"ok"`
		AuthKind       string          `json:"auth_kind"`
		ResourceTicket *ResourceTicket `json:"resource_ticket"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || body.AuthKind != "bearer" || body.ResourceTicket == nil || body.ResourceTicket.Token == "" {
		t.Fatalf("auth check = %#v", body)
	}
}

func TestAuthMiddlewareRejectsQueryKeyForSessionFileJSON(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/v1/sessions/session-id/file?path=paper.pdf&key=secret", nil)
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "secret"}).withAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})).ServeHTTP(res, req)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
}

func TestAuthMiddlewareRejectsQueryKeyOnMutations(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/v1/onboarding?key=secret", nil)
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "secret"}).withAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})).ServeHTTP(res, req)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
}

func TestAuthMiddlewareRejectsLocalBrowserExtensionWithoutKey(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/v1/sessions/thread/browser", nil)
	req.RemoteAddr = "127.0.0.1:53124"
	req.Header.Set("Origin", "chrome-extension://abcdefghijklmnopabcdefghijklmnop")
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "root-key"}).withAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})).ServeHTTP(res, req)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
}

func TestAuthMiddlewareRejectsWebsiteOriginBrowserExtensionWithoutKey(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/v1/sessions/thread/browser", nil)
	req.RemoteAddr = "127.0.0.1:53124"
	req.Header.Set("Origin", "https://example.com")
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "root-key"}).withAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})).ServeHTTP(res, req)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
}

func TestAuthMiddlewareRejectsMalformedChromeExtensionOriginWithoutKey(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/v1/sessions/thread/browser", nil)
	req.RemoteAddr = "127.0.0.1:53124"
	req.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "root-key"}).withAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})).ServeHTTP(res, req)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
}

func TestAuthMiddlewareRejectsRemoteBrowserExtensionWithoutKey(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/v1/sessions/thread/browser", nil)
	req.RemoteAddr = "203.0.113.10:53124"
	req.Header.Set("Origin", "chrome-extension://abcdefghijklmnopabcdefghijklmnop")
	res := httptest.NewRecorder()
	(&Server{ModelCatalog: modelcatalog.NewService(nil), AuthKey: "root-key"}).withAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})).ServeHTTP(res, req)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
}

// The project panel opens its overview stream with a resource ticket, the
// way EventSource authenticates; other project routes still need the key.
func TestAuthMiddlewareAcceptsResourceTicketOnProjectOverviewStream(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	handler := (&Server{AuthKey: "secret", Routes: Routes{
		{Pattern: "GET /v1/spaces/{id}/overview/events", Handler: ok},
		{Pattern: "GET /v1/spaces/{id}/overview", Handler: ok},
	}}).Handler()
	ticket := issueResourceTicket("secret", time.Now()).Token
	for path, want := range map[string]int{
		"/v1/spaces/prj_1/overview/events?ticket=" + ticket:   http.StatusOK,
		"/v1/spaces/prj_1/overview?ticket=" + ticket:          http.StatusUnauthorized,
		"/v1/spaces/prj_1/overview/events?ticket=tk_forged.x": http.StatusUnauthorized,
	} {
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, path, nil))
		if res.Code != want {
			t.Fatalf("GET %s = %d, want %d", path, res.Code, want)
		}
	}
}

func TestSwarmResourceTicketsAuthorizeOnlyScreenshotGETs(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	handler := (&Server{AuthKey: "secret", Routes: Routes{
		{Pattern: "GET /v1/threads/{id}/swarm", Handler: ok},
		{Pattern: "GET /v1/threads/{id}/swarm/screenshots/{seq}/{index}", Handler: ok},
	}}).Handler()
	ticket := issueResourceTicket("secret", time.Now()).Token
	overview := "/v1/threads/thread_1/swarm"
	screenshot := overview + "/screenshots/12/0"
	cases := []struct {
		name, method, path, ticket, bearer string
		status                             int
	}{
		{"valid screenshot ticket", "GET", screenshot, ticket, "", http.StatusOK},
		{"tampered screenshot ticket", "GET", screenshot, ticket + "x", "", http.StatusUnauthorized},
		{"valid overview ticket", "GET", overview, ticket, "", http.StatusUnauthorized},
		{"tampered overview ticket", "GET", overview, ticket + "x", "", http.StatusUnauthorized},
		{"overview bearer", "GET", overview, "", "secret", http.StatusOK},
		{"missing thread", "GET", "/v1/threads//swarm/screenshots/12/0", ticket, "", http.StatusUnauthorized},
		{"negative sequence", "GET", overview + "/screenshots/-1/0", ticket, "", http.StatusUnauthorized},
		{"nonnumeric index", "GET", overview + "/screenshots/12/a", ticket, "", http.StatusUnauthorized},
		{"extra path", "GET", screenshot + "/extra", ticket, "", http.StatusUnauthorized},
		{"other method", "HEAD", screenshot, ticket, "", http.StatusUnauthorized},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path+"?ticket="+tc.ticket, nil)
			if tc.bearer != "" {
				req.Header.Set("Authorization", "Bearer "+tc.bearer)
			}
			res := httptest.NewRecorder()
			handler.ServeHTTP(res, req)
			if res.Code != tc.status {
				t.Fatalf("status = %d, want %d", res.Code, tc.status)
			}
		})
	}
}
