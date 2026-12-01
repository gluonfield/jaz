package app

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/wins/jaz/backend/internal/cloudsync"
	cloudapi "github.com/wins/jaz/backend/internal/httpapi/cloud"
	"github.com/wins/jaz/backend/internal/projects"
	"github.com/wins/jaz/backend/internal/runtimefiles"
	"github.com/wins/jaz/backend/internal/server"
	sqlitestore "github.com/wins/jaz/backend/internal/storage/sqlite"
)

func TestDesktopCloudEnvironmentRoutes(t *testing.T) {
	var drafts int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		body, _ := io.ReadAll(r.Body)
		var response string
		switch r.Method + " " + r.URL.Path {
		case "GET /.well-known/jaz-server":
			response = `{"ok":true,"mode":"cloud","auth":"oidc"}`
		case "GET /v1/auth/me":
			response = `{"user_id":"owner","org_id":"demo","role":"member"}`
		case "GET /v1/environments":
			response = `{"environments":[{"id":"env","name":"API services"}]}`
		case "PUT /v1/environments/env/draft":
			drafts++
			response = `{"id":"env","saved":` + string(body) + `}`
		case "POST /v1/spaces":
			if !strings.Contains(string(body), `"default_environment_id":"env"`) {
				t.Errorf("space create lost its environment: %s", body)
			}
			response = `{"id":"project","name":"Demo","default_environment_id":"env"}`
		case "POST /v1/threads":
			if !strings.Contains(string(body), `"environment_id":"env"`) {
				t.Errorf("thread create lost its environment: %s", body)
			}
			response = `{"id":"thread","owner_user_id":"owner","run_id":"thread","status":"idle","visibility":"private"}`
		default:
			response = "{}"
		}
		_, _ = io.WriteString(w, response)
	}))
	defer upstream.Close()

	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	cloud := cloudsync.New(store, nil)
	if _, err := cloud.Connect(t.Context(), cloudsync.ConnectRequest{URL: upstream.URL, Token: "test-token"}); err != nil {
		t.Fatal(err)
	}
	handler := (&server.Server{Store: store, Cloud: cloud, Routes: append(appendCloudRoutes(nil, cloud, nil), projectRoutes(projects.New(runtimefiles.New(store.RootDir()), store), nil, cloud)...), AuthKey: "local-key"}).Handler()

	const draft = `{"revision":1,"draft":{"name":"API services"}}`
	for _, tc := range []struct {
		method, path, workspace, body, want string
		status                              int
	}{
		{"GET", "/v1/environments", "", "", `"name":"API services"`, 200},
		{"PUT", "/v1/environments/env/draft", cloud.ActiveWorkspaceID(), draft, `"saved":` + draft, 200},
		{"PUT", "/v1/environments/env/draft", "another-workspace", draft, "active Cloud workspace changed", 409},
		{"POST", "/v1/spaces", "", `{"name":"Demo","default_environment_id":"env"}`, `"default_environment_id":"env"`, 201},
		{"POST", "/v1/sessions", "", `{"backend":"cloud","title":"Scoped","environment_id":"env"}`, `"owner_user_id":"owner"`, 200},
	} {
		r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		r.Header.Set("Authorization", "Bearer local-key")
		if tc.workspace != "" {
			r.Header.Set(cloudapi.WorkspaceHeader, tc.workspace)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, r)
		if response.Code != tc.status || !strings.Contains(response.Body.String(), tc.want) {
			t.Errorf("%s %s = %d %s, want %d containing %s", tc.method, tc.path, response.Code, response.Body, tc.status, tc.want)
		}
	}
	if drafts != 1 {
		t.Errorf("upstream received %d draft writes, want only the one for the active workspace", drafts)
	}
}
