package app

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestDesktopCloudProjectContract(t *testing.T) {
	const project = `{"id":"project","name":"Demo","description":"Design notes","starred":true,"default_model":"gpt-5.4","role":"viewer","file_count":1}`
	const archived = `{"id":"archived","name":"Old project","archived":true}`
	const fileRoute = "/v1/spaces/project/files/content"
	const botFileRoute = "/v1/bots/assistant/project/files/content"
	payload := strings.Repeat("x", (4<<20)+1)
	var spacesStatus atomic.Int32
	var retryUploads atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /.well-known/jaz-server":
			_, _ = io.WriteString(w, `{"ok":true,"mode":"cloud","auth":"oidc"}`)
		case "GET /v1/auth/me":
			_, _ = io.WriteString(w, `{"user_id":"owner","org_id":"demo","role":"member"}`)
		case "POST /v1/auth/refresh":
			_, _ = io.WriteString(w, `{"token":"refreshed","refresh_token":"next","user":{"user_id":"owner","org_id":"demo","role":"member"}}`)
		case "GET /v1/spaces":
			if status := int(spacesStatus.Load()); status != 0 {
				w.WriteHeader(status)
				return
			}
			item := project
			if r.URL.Query().Get("archived") == "true" {
				item = archived
			}
			_, _ = io.WriteString(w, `{"spaces":[`+item+`]}`)
		case "POST /v1/spaces":
			var input cloudsync.CreateSpaceRequest
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil || !input.Starred || !input.Archived || input.DefaultModel != "gpt-5.4" || input.Description != "Description" {
				t.Errorf("unexpected create fields: %+v, %v", input, err)
			}
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, archived)
		case "PUT " + fileRoute, "PUT " + botFileRoute:
			data, err := io.ReadAll(r.Body)
			if r.URL.Query().Get("path") == "retry.txt" {
				retryUploads.Add(1)
				if err != nil || string(data) != "retry content" {
					t.Errorf("retry upload changed: %q, %v", data, err)
				}
				if r.Header.Get("Authorization") != "Bearer refreshed" {
					w.WriteHeader(http.StatusUnauthorized)
					return
				}
				_, _ = io.WriteString(w, `{"path":"retry.txt"}`)
				return
			}
			if err != nil || string(data) != payload || r.URL.Query().Get("path") != "guides/brief.txt" {
				t.Errorf("upload changed (%d bytes): %v", len(data), err)
			}
			_, _ = io.WriteString(w, `{"path":"guides/brief.txt"}`)
		case "GET " + fileRoute:
			if r.URL.Query().Get("path") == "short.txt" {
				w.Header().Set("X-ProjectFS-Total-Size", "1")
				w.Header().Set("Content-Range", "bytes */1")
				w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
				return
			}
			if r.Header.Get("Range") != "bytes=1-3" || r.URL.Query().Get("path") != "guides/brief.txt" {
				t.Errorf("incorrect range request: %v %v", r.Header, r.URL.Query())
			}
			w.Header().Set("Content-Type", "text/plain")
			w.Header().Set("X-ProjectFS-Total-Size", "8")
			w.Header().Set("Content-Range", "bytes 1-3/8")
			w.WriteHeader(http.StatusPartialContent)
			_, _ = io.WriteString(w, "ata")
		default:
			_, _ = io.WriteString(w, "{}")
		}
	}))
	defer upstream.Close()

	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	cloud := cloudsync.New(store, nil)
	if _, err := cloud.Connect(t.Context(), cloudsync.ConnectRequest{URL: upstream.URL, Token: "test-token", RefreshToken: "initial-refresh"}); err != nil {
		t.Fatal(err)
	}
	handler := cloudHandler(store, cloud)
	request := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer local-key")
		if method == http.MethodGet && strings.HasPrefix(path, fileRoute) {
			r.Header.Set("Range", "bytes=1-3")
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, r)
		if response.Code != status {
			t.Fatalf("%s %s = %d %s, want %d", method, path, response.Code, response.Body, status)
		}
		return response
	}
	checkActive := func() {
		t.Helper()
		rec := request(http.MethodGet, "/v1/spaces", "", http.StatusOK)
		var result struct {
			Spaces []storage.CloudSpace `json:"spaces"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || len(result.Spaces) != 1 {
			t.Fatalf("project list = %s, err=%v", rec.Body, err)
		}
		got := result.Spaces[0]
		if got.Description != "Design notes" || !got.Starred || got.DefaultModel != "gpt-5.4" || got.Role != "viewer" || got.FileCount != 1 {
			t.Fatalf("incomplete project metadata: %+v", got)
		}
	}
	checkActive()
	if rec := request(http.MethodGet, "/v1/spaces?archived=true", "", http.StatusOK); !strings.Contains(rec.Body.String(), `"id":"archived"`) {
		t.Fatalf("archived projects = %s", rec.Body)
	}
	request(http.MethodPost, "/v1/spaces", `{"name":"Old project","description":"Description","starred":true,"archived":true,"default_model":"gpt-5.4"}`, http.StatusCreated)
	path := fileRoute + "?path=guides%2Fbrief.txt"
	request(http.MethodPut, path, payload, http.StatusOK)
	request(http.MethodPut, botFileRoute+"?path=guides%2Fbrief.txt", payload, http.StatusOK)
	read := request(http.MethodGet, path, "", http.StatusPartialContent)
	if read.Header().Get("Content-Range") != "bytes 1-3/8" || read.Body.String() != "ata" {
		t.Fatalf("range response = %v %s", read.Header(), read.Body)
	}
	short := request(http.MethodGet, fileRoute+"?path=short.txt", "", http.StatusRequestedRangeNotSatisfiable)
	if short.Header().Get("Content-Range") != "bytes */1" {
		t.Fatalf("unsatisfiable range response dropped file size: %v", short.Header())
	}
	retryPath := fileRoute + "?path=retry.txt"
	request(http.MethodPut, retryPath, "retry content", http.StatusUnauthorized)
	if got := retryUploads.Load(); got != 1 {
		t.Fatalf("streamed request was sent %d times", got)
	}
	request(http.MethodPut, retryPath, "retry content", http.StatusOK)

	spacesStatus.Store(http.StatusServiceUnavailable)
	checkActive()
	spacesStatus.Store(http.StatusForbidden)
	request(http.MethodGet, "/v1/spaces", "", http.StatusForbidden)
}

func TestDesktopProjectDownloadLinks(t *testing.T) {
	const file = `{"page":1}`
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer cloud-token" || r.URL.Query().Has("ticket") || r.URL.Query().Get("path") != "docs/guide.json" {
			t.Error("incorrect project file credentials or path")
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Disposition", `attachment; filename="guide.json"`)
		w.Header().Set("X-ProjectFS-Total-Size", "10")
		_, _ = io.WriteString(w, file)
	})
	desktop, ticket := cloudDesktopWithTicket(t, upstream)
	for _, path := range []string{"/v1/spaces/project/files", "/v1/bots/assistant/project/files"} {
		endpoint := desktop.URL + path + "/content" + ticket + "&path=docs%2Fguide.json"
		res, err := desktop.Client().Get(endpoint)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || res.StatusCode != http.StatusOK || string(body) != file || res.ContentLength != int64(len(file)) || res.Header.Get("X-ProjectFS-Total-Size") != "10" {
			t.Errorf("%s = %d %q %v, %v", path, res.StatusCode, body, res.Header, err)
		}
		for method, target := range map[string]string{http.MethodGet: path + ticket, http.MethodPut: path + "/content" + ticket} {
			req := httptest.NewRequest(method, target, nil)
			rec := httptest.NewRecorder()
			desktop.Config.Handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusUnauthorized {
				t.Errorf("%s %s allowed a download ticket: %d", method, path, rec.Code)
			}
		}
	}
}
