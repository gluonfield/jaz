package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"math/rand"
	"mime"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/attachments"
	"github.com/gluonfield/jaz/backend/internal/filepathx"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestSessionFileRead(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "src", "previewWebview.ts")
	if err := os.WriteFile(file, []byte("export type Preview = string\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:       "file-session",
		RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: dir},
	})
	if err != nil {
		t.Fatal(err)
	}
	noCwd, err := store.CreateSession(storage.CreateSession{Slug: "no-cwd"})
	if err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: store}).Handler()

	get := func(path string, want int) sessionFileResponse {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("GET %s = %d, want %d; body = %s", path, res.Code, want, res.Body.String())
		}
		var got sessionFileResponse
		if want == http.StatusOK {
			if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
		}
		return got
	}

	relative := get("/v1/sessions/"+session.ID+"/file?path=src/previewWebview.ts", http.StatusOK)
	if relative.Path != file || relative.RelativePath != "src/previewWebview.ts" || !strings.Contains(relative.Content, "Preview") {
		t.Fatalf("relative read = %#v", relative)
	}

	absolute := get("/v1/sessions/"+session.ID+"/file?path="+url.QueryEscape(file), http.StatusOK)
	if absolute.Path != file || absolute.Content != relative.Content {
		t.Fatalf("absolute read = %#v", absolute)
	}

	fileURL := get("/v1/sessions/"+session.ID+"/file?path="+url.QueryEscape(filepathx.FileURI(file)), http.StatusOK)
	if fileURL.Path != file || fileURL.Content != relative.Content {
		t.Fatalf("file URL read = %#v", fileURL)
	}

	pixels := image.NewNRGBA(image.Rect(0, 0, 1024, 512))
	if _, err := rand.New(rand.NewSource(1)).Read(pixels.Pix); err != nil {
		t.Fatal(err)
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, pixels); err != nil {
		t.Fatal(err)
	}
	if encoded.Len() <= sessionFileReadLimit {
		t.Fatal("image must exceed the text preview limit")
	}
	rawHandler := (&Server{Store: store, AuthKey: "image-key"}).Handler()
	for _, asset := range []struct {
		name        string
		contentType string
		disposition string
		content     []byte
	}{
		{"Track #1.MP3", "audio/mpeg", "inline", []byte("0123456789")},
		{"sample.wav", "audio/wav", "inline", []byte("0123456789")},
		{"recording.m4a", "audio/mp4", "inline", []byte("0123456789")},
		{"speech.aac", "audio/aac", "inline", []byte("0123456789")},
		{"note.ogg", "audio/ogg", "inline", []byte("0123456789")},
		{"music.flac", "audio/flac", "inline", []byte("0123456789")},
		{"demo.MP4", "video/mp4", "inline", []byte("0123456789")},
		{"clip.webm", "video/webm", "inline", []byte("0123456789")},
		{"take.mov", "video/quicktime", "inline", []byte("0123456789")},
		{"paper.pdf", "application/pdf", "inline", []byte("%PDF-1.7\nbody")},
		{"chart #1.png", "image/png", "inline", encoded.Bytes()},
		{"chart #1.svg", "image/svg+xml", "attachment", []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`)},
		{"report.HTML", "application/octet-stream", "attachment", []byte("<!doctype html><title>Report</title>")},
		{"report.xhtml", "application/octet-stream", "attachment", []byte("<html xmlns='http://www.w3.org/1999/xhtml'/>")},
		{"report.xml", "application/octet-stream", "attachment", []byte("<?xml version='1.0'?><report/>")},
		{"report.js", "application/octet-stream", "attachment", []byte("const report = {}")},
		{"unknown", "application/octet-stream", "attachment", []byte("<!doctype html><title>Report</title>")},
	} {
		t.Run(asset.name, func(t *testing.T) {
			file := filepath.Join(dir, asset.name)
			if err := os.WriteFile(file, asset.content, 0o644); err != nil {
				t.Fatal(err)
			}
			for _, reference := range []string{asset.name, file, filepathx.FileURI(file)} {
				for _, key := range []string{"", "wrong-key", "image-key"} {
					params := url.Values{"path": {reference}, "raw": {"1"}}
					req := httptest.NewRequest(http.MethodGet, "/v1/sessions/"+session.ID+"/file?"+params.Encode(), nil)
					req.Header.Set("Authorization", "Bearer "+key)
					if strings.HasPrefix(asset.contentType, "video/") || strings.HasPrefix(asset.contentType, "audio/") {
						req.Header.Set("Range", "bytes=4-7")
					}
					res := httptest.NewRecorder()
					rawHandler.ServeHTTP(res, req)
					if key != "image-key" {
						if res.Code != http.StatusUnauthorized {
							t.Fatalf("unauthenticated raw file status = %d", res.Code)
						}
						continue
					}
					if req.Header.Get("Range") != "" {
						if res.Code != http.StatusPartialContent || res.Body.String() != "4567" || res.Header().Get("Content-Range") != "bytes 4-7/10" {
							t.Fatalf("raw range: %d %v %q", res.Code, res.Header(), res.Body)
						}
					} else if res.Code != http.StatusOK || !bytes.Equal(res.Body.Bytes(), asset.content) {
						t.Fatalf("raw file %q: status = %d, received %d bytes, want %d", reference, res.Code, res.Body.Len(), len(asset.content))
					}
					if got := res.Header().Get("Content-Type"); got != asset.contentType {
						t.Fatalf("Content-Type = %q, want %q", got, asset.contentType)
					}
					disposition, attributes, err := mime.ParseMediaType(res.Header().Get("Content-Disposition"))
					if err != nil || disposition != asset.disposition || attributes["filename"] != asset.name {
						t.Fatalf("Content-Disposition = %q, %v, %v", disposition, attributes, err)
					}
					if got := res.Header().Get("Content-Security-Policy"); got != "default-src 'none'; sandbox" {
						t.Fatalf("Content-Security-Policy = %q", got)
					}
					if got := res.Header().Get("X-Content-Type-Options"); got != "nosniff" {
						t.Fatalf("X-Content-Type-Options = %q", got)
					}
					if got := res.Header().Get("Cache-Control"); got != "no-store" {
						t.Fatalf("mutable file Cache-Control = %q, want no-store", got)
					}
				}
			}
			params := url.Values{"path": {asset.name}, "raw": {"1"}, "download": {"1"}}
			req := httptest.NewRequest(http.MethodGet, "/v1/sessions/"+session.ID+"/file?"+params.Encode(), nil)
			req.Header.Set("Authorization", "Bearer image-key")
			res := httptest.NewRecorder()
			rawHandler.ServeHTTP(res, req)
			if res.Code != http.StatusOK || !bytes.Equal(res.Body.Bytes(), asset.content) {
				t.Fatalf("download: status = %d, bytes = %d", res.Code, res.Body.Len())
			}
			if got := res.Header().Get("Content-Disposition"); !strings.HasPrefix(got, "attachment;") || !strings.Contains(got, asset.name) {
				t.Fatalf("download Content-Disposition = %q", got)
			}
		})
	}

	get("/v1/sessions/"+session.ID+"/file?path=missing.txt", http.StatusNotFound)
	get("/v1/sessions/"+noCwd.ID+"/file?path=src/previewWebview.ts", http.StatusBadRequest)
}

func TestSessionFileWrite(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "part.stl")
	if err := os.WriteFile(file, []byte("solid a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "write", RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: dir}})
	if err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: store}).Handler()
	fileURL := "/v1/sessions/" + session.ID + "/file?path=part.stl&raw=1"
	send := func(method, body, ifMatch string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, fileURL, strings.NewReader(body))
		if ifMatch != "" {
			req.Header.Set("If-Match", ifMatch)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}

	// Each version differs in size, as coarse file timestamps can repeat
	// within a test.
	read := send(http.MethodGet, "", "")
	original := read.Header().Get("ETag")
	if read.Code != http.StatusOK || original == "" {
		t.Fatalf("raw read = %d with ETag %q", read.Code, original)
	}
	var document sessionFileResponse
	documentRead := httptest.NewRecorder()
	handler.ServeHTTP(documentRead, httptest.NewRequest(http.MethodGet, strings.TrimSuffix(fileURL, "&raw=1"), nil))
	if err := json.Unmarshal(documentRead.Body.Bytes(), &document); err != nil || document.Version != original {
		t.Fatalf("document read has version %q, want %q (%v)", document.Version, original, err)
	}
	saved := send(http.MethodPut, "solid bb\n", original)
	if saved.Code != http.StatusNoContent || saved.Header().Get("ETag") == original {
		t.Fatalf("save = %d with ETag %q", saved.Code, saved.Header().Get("ETag"))
	}
	if data, _ := os.ReadFile(file); string(data) != "solid bb\n" {
		t.Fatalf("file = %q", data)
	}
	if again := send(http.MethodGet, "", ""); again.Header().Get("ETag") != saved.Header().Get("ETag") {
		t.Fatalf("read after save has ETag %q, want %q", again.Header().Get("ETag"), saved.Header().Get("ETag"))
	}
	stale := send(http.MethodPut, "solid ccc\n", original)
	if stale.Code != http.StatusPreconditionFailed || stale.Header().Get("ETag") != saved.Header().Get("ETag") {
		t.Fatalf("a save against an old version = %d with ETag %q", stale.Code, stale.Header().Get("ETag"))
	}
	if data, _ := os.ReadFile(file); string(data) != "solid bb\n" {
		t.Fatalf("a refused save overwrote the file: %q", data)
	}
	if blind := send(http.MethodPut, "solid dddd\n", ""); blind.Code != http.StatusNoContent {
		t.Fatalf("a save without If-Match = %d", blind.Code)
	}
	big := send(http.MethodPut, strings.Repeat("x", sessionFileWriteLimit+1), "")
	if big.Code != http.StatusRequestEntityTooLarge || !strings.Contains(big.Body.String(), `"max_bytes":10485760`) {
		t.Fatalf("an oversized save = %d %s", big.Code, big.Body.String())
	}
	if data, _ := os.ReadFile(file); string(data) != "solid dddd\n" {
		t.Fatalf("an oversized save changed the file: %q", data)
	}
	create := func(path, body string) int {
		t.Helper()
		req := httptest.NewRequest(http.MethodPut, "/v1/sessions/"+session.ID+"/file?path="+path+"&raw=1", strings.NewReader(body))
		req.Header.Set("If-None-Match", "*")
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res.Code
	}
	if code := create("images/sketch.png", "png"); code != http.StatusCreated {
		t.Fatalf("creating a file = %d", code)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "images", "sketch.png")); string(data) != "png" {
		t.Fatalf("created file = %q", data)
	}
	if code := create("part.stl", "solid e\n"); code != http.StatusPreconditionFailed {
		t.Fatalf("creating a file that exists = %d", code)
	}
	if data, _ := os.ReadFile(file); string(data) != "solid dddd\n" {
		t.Fatalf("creating a file that exists replaced it: %q", data)
	}
}

func TestSessionFileConfinement(t *testing.T) {
	base := t.TempDir()
	cwd := filepath.Join(base, "work")
	attached := filepath.Join(base, "attached")
	outside := filepath.Join(base, "work-private")
	for _, dir := range []string{cwd, attached, outside} {
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "note.txt"), []byte("original"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug: "confined",
		RuntimeRef: &storage.RuntimeRef{
			Type:                  storage.RuntimeACP,
			Cwd:                   cwd,
			AdditionalDirectories: []storage.RuntimeDirectory{{Cwd: attached}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	group, err := store.CreateSession(storage.CreateSession{Slug: "group"})
	if err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: store, AuthKey: "file-key"}).Handler()
	fileReq := func(id, method, path string, raw bool, create bool) *httptest.ResponseRecorder {
		params := url.Values{"path": {path}}
		if raw {
			params.Set("raw", "1")
		}
		req := httptest.NewRequest(method, "/v1/sessions/"+id+"/file?"+params.Encode(), strings.NewReader("modified"))
		req.Header.Set("Authorization", "Bearer file-key")
		if create {
			req.Header.Set("If-None-Match", "*")
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	assertReadOnly := func(t *testing.T, id, path string) {
		t.Helper()
		res := fileReq(id, http.MethodGet, path, false, false)
		var file sessionFileResponse
		if err := json.Unmarshal(res.Body.Bytes(), &file); err != nil || res.Code != http.StatusOK || file.Content != "original" || !file.ReadOnly || file.RelativePath != "" {
			t.Fatalf("read %s = %d %s", path, res.Code, res.Body.String())
		}
		if res := fileReq(id, http.MethodGet, path, true, false); res.Code != http.StatusOK || res.Body.String() != "original" {
			t.Fatalf("raw read %s = %d %s", path, res.Code, res.Body.String())
		}
	}
	assertWriteBlocked := func(t *testing.T, id, existing, absent string) {
		t.Helper()
		for _, res := range []*httptest.ResponseRecorder{
			fileReq(id, http.MethodPut, existing, false, false),
			fileReq(id, http.MethodPut, absent, false, true),
		} {
			if res.Code < 400 || res.Code >= 500 {
				t.Fatalf("unconfined write = %d %s", res.Code, res.Body.String())
			}
		}
		if data, err := os.ReadFile(filepath.Join(outside, "note.txt")); err != nil || string(data) != "original" {
			t.Fatalf("outside file = %q, %v", data, err)
		}
		if _, err := os.Stat(filepath.Join(outside, "new")); !os.IsNotExist(err) {
			t.Fatalf("outside directory was created or could not be inspected: %v", err)
		}
	}
	t.Run("outside the working directories", func(t *testing.T) {
		for _, tc := range []struct{ existing, absent string }{
			{"../work-private/note.txt", "../work-private/new/note.txt"},
			{filepath.Join(outside, "note.txt"), filepath.Join(outside, "new", "note.txt")},
			{filepathx.FileURI(filepath.Join(outside, "note.txt")), filepathx.FileURI(filepath.Join(outside, "new", "note.txt"))},
		} {
			assertReadOnly(t, session.ID, tc.existing)
			assertWriteBlocked(t, session.ID, tc.existing, tc.absent)
		}
	})
	t.Run("session without a working directory", func(t *testing.T) {
		path := filepath.Join(outside, "note.txt")
		assertReadOnly(t, group.ID, path)
		assertWriteBlocked(t, group.ID, path, filepath.Join(outside, "new", "note.txt"))
	})
	t.Run("symlinks", func(t *testing.T) {
		if err := os.Symlink(filepath.Join("..", "work-private"), filepath.Join(cwd, "outside")); err != nil {
			if os.IsPermission(err) || runtime.GOOS == "windows" {
				t.Skipf("cannot create symlinks: %v", err)
			}
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(outside, "note.txt"), filepath.Join(cwd, "external.txt")); err != nil {
			t.Fatal(err)
		}
		assertReadOnly(t, session.ID, "outside/note.txt")
		assertReadOnly(t, session.ID, "external.txt")
		assertWriteBlocked(t, session.ID, "outside/note.txt", "outside/new/note.txt")
		assertWriteBlocked(t, session.ID, "external.txt", "outside/new/note.txt")
		if err := os.Symlink("note.txt", filepath.Join(cwd, "internal.txt")); err != nil {
			t.Fatal(err)
		}
		if res := fileReq(session.ID, http.MethodGet, "internal.txt", true, false); res.Code != http.StatusOK || res.Body.String() != "original" {
			t.Fatalf("internal symlink = %d %s", res.Code, res.Body.String())
		}
	})
	t.Run("attached folder", func(t *testing.T) {
		path := filepath.Join(attached, "note.txt")
		res := fileReq(session.ID, http.MethodGet, path, false, false)
		var file sessionFileResponse
		if err := json.Unmarshal(res.Body.Bytes(), &file); err != nil || res.Code != http.StatusOK || file.Content != "original" || file.ReadOnly {
			t.Fatalf("attached file = %d %s", res.Code, res.Body.String())
		}
		if res := fileReq(session.ID, http.MethodPut, path, false, false); res.Code != http.StatusNoContent {
			t.Fatalf("attached file write = %d %s", res.Code, res.Body.String())
		}
		if data, err := os.ReadFile(path); err != nil || string(data) != "modified" {
			t.Fatalf("attached file = %q, %v", data, err)
		}
	})
}

func fileRequest(handler http.Handler, method, path, bearer string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestRawSessionFileGrant(t *testing.T) {
	dir := t.TempDir()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ids := []string{"first-file-session", "second-file-session"}
	for _, id := range ids {
		if err := store.SaveSession(storage.Session{
			ID: id, Slug: id + "-slug", WorkspaceID: storage.LocalWorkspaceID,
			RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: dir},
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, path := range []string{"note.txt", "other.txt"} {
		if err := os.WriteFile(filepath.Join(dir, path), []byte("hello"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	handler := (&Server{Store: store, AuthKey: "file-key"}).Handler()
	first := "/v1/sessions/" + ids[0]
	second := "/v1/sessions/" + ids[1]
	mint := first + "/file/grant?path=note.txt"
	check := fileRequest(handler, http.MethodGet, "/v1/auth/check", "file-key")
	var auth struct {
		Ticket ResourceTicket `json:"resource_ticket"`
	}
	if err := json.Unmarshal(check.Body.Bytes(), &auth); err != nil || auth.Ticket.Token == "" {
		t.Fatalf("auth check = %d %s, %v", check.Code, check.Body.String(), err)
	}
	ambient := "&ticket=" + url.QueryEscape(auth.Ticket.Token)
	if res := fileRequest(handler, http.MethodPost, mint+ambient, ""); res.Code != http.StatusUnauthorized {
		t.Fatalf("ambient ticket could mint a grant: %d", res.Code)
	}
	granted := fileRequest(handler, http.MethodPost, mint, "file-key")
	var grant ResourceTicket
	if err := json.Unmarshal(granted.Body.Bytes(), &grant); err != nil || granted.Code != http.StatusOK || grant.Token == "" {
		t.Fatalf("mint = %d %s, %v", granted.Code, granted.Body.String(), err)
	}
	asset := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, first+"/assets/grant", strings.NewReader(`{"path":"note.txt"}`))
	req.Header.Set("Authorization", "Bearer file-key")
	handler.ServeHTTP(asset, req)
	var grantedAsset assetGrantResponse
	if err := json.Unmarshal(asset.Body.Bytes(), &grantedAsset); err != nil || asset.Code != http.StatusOK {
		t.Fatalf("asset mint = %d %s, %v", asset.Code, asset.Body.String(), err)
	}
	assetURL, err := url.Parse(grantedAsset.URL)
	if err != nil || assetURL.Query().Get("grant") == "" {
		t.Fatalf("asset grant URL is invalid: %v", err)
	}
	assetGrant := "&grant=" + url.QueryEscape(assetURL.Query().Get("grant"))
	query := "&grant=" + url.QueryEscape(grant.Token)
	for _, tc := range []struct {
		method string
		url    string
		status int
	}{
		{http.MethodGet, first + "/file?path=note.txt&raw=1" + query, http.StatusOK},
		{http.MethodHead, first + "/file?path=note.txt&raw=1" + query, http.StatusOK},
		{http.MethodGet, first + "/file?path=note.txt&raw=1" + ambient, http.StatusUnauthorized},
		{http.MethodGet, first + "/file?path=note.txt&raw=1" + assetGrant, http.StatusUnauthorized},
		{http.MethodGet, first + "/file?path=other.txt&raw=1" + query, http.StatusUnauthorized},
		{http.MethodGet, second + "/file?path=note.txt&raw=1" + query, http.StatusUnauthorized},
		{http.MethodGet, first + "/assets/note.txt?" + strings.TrimPrefix(query, "&"), http.StatusUnauthorized},
		{http.MethodGet, first + "/file?path=note.txt" + query, http.StatusUnauthorized},
		{http.MethodPut, first + "/file?path=note.txt&raw=1" + query, http.StatusUnauthorized},
	} {
		if res := fileRequest(handler, tc.method, tc.url, ""); res.Code != tc.status {
			t.Errorf("%s %s = %d, want %d; %s", tc.method, tc.url, res.Code, tc.status, res.Body.String())
		}
	}
	if err := store.DeleteThread(ids[0]); err != nil {
		t.Fatal(err)
	}
	session, err := store.LoadSession(ids[1])
	if err != nil {
		t.Fatal(err)
	}
	session.Slug = ids[0]
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	raw := first + "/file?path=note.txt&raw=1"
	if res := fileRequest(handler, http.MethodGet, raw, "file-key"); res.Code != http.StatusOK {
		t.Fatalf("bearer request via reassigned slug = %d %s", res.Code, res.Body.String())
	}
	if res := fileRequest(handler, http.MethodGet, raw+query, ""); res.Code != http.StatusUnauthorized {
		t.Fatalf("deleted session's grant accepted for replacement session: %d", res.Code)
	}
}

func TestSessionFileReadsThreadAttachmentsOutsideWorkingDirectories(t *testing.T) {
	workspace := t.TempDir()
	cwd := t.TempDir()
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	thread, err := store.CreateSession(storage.CreateSession{
		Slug:       "project",
		RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: cwd},
	})
	if err != nil {
		t.Fatal(err)
	}
	other, err := store.CreateSession(storage.CreateSession{
		Slug:       "other",
		RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: workspace},
	})
	if err != nil {
		t.Fatal(err)
	}
	server := &Server{Store: store, Workspace: workspace, AuthKey: "file-key"}
	handler := server.Handler()
	const body = "Attachment contents"
	attachment, err := server.storeAttachment(thread.ID, "project brief.txt", "text/plain", strings.NewReader(body), 1024)
	if err != nil {
		t.Fatal(err)
	}
	req := func(method, id, action, path, grant string) *httptest.ResponseRecorder {
		t.Helper()
		params := url.Values{"path": {path}}
		if grant != "" {
			params.Set("raw", "1")
			params.Set("grant", grant)
		}
		request := httptest.NewRequest(method, "/v1/sessions/"+id+action+"?"+params.Encode(), strings.NewReader("overwrite"))
		if grant == "" {
			request.Header.Set("Authorization", "Bearer file-key")
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, request)
		return res
	}
	path := filepathx.FileURI(attachment.ServerPath)
	metadata := req(http.MethodGet, thread.ID, "/file", path, "")
	var file sessionFileResponse
	if err := json.Unmarshal(metadata.Body.Bytes(), &file); err != nil || metadata.Code != http.StatusOK ||
		file.Path != attachment.ServerPath || file.Content != body || !file.ReadOnly || file.RelativePath != "" {
		t.Fatalf("attachment preview = %d %+v, %v", metadata.Code, file, err)
	}
	minted := req(http.MethodPost, thread.ID, "/file/grant", path, "")
	var grant ResourceTicket
	if err := json.Unmarshal(minted.Body.Bytes(), &grant); err != nil || minted.Code != http.StatusOK || grant.Token == "" {
		t.Fatalf("attachment grant = %d %s, %v", minted.Code, minted.Body.String(), err)
	}
	if raw := req(http.MethodGet, thread.ID, "/file", path, grant.Token); raw.Code != http.StatusOK || raw.Body.String() != body {
		t.Fatalf("raw attachment = %d %s", raw.Code, raw.Body.String())
	}
	for _, tc := range []struct {
		method, id, action, path, grant string
		status                          int
	}{
		{http.MethodPut, thread.ID, "/file", path, "", http.StatusForbidden},
		{http.MethodPut, other.ID, "/file", strings.Replace(attachment.ServerPath, attachments.Directory, strings.ToUpper(attachments.Directory), 1), "", http.StatusForbidden},
		{http.MethodGet, other.ID, "/file", path, grant.Token, http.StatusUnauthorized},
	} {
		if res := req(tc.method, tc.id, tc.action, tc.path, tc.grant); res.Code != tc.status {
			t.Errorf("%s %s = %d, want %d: %s", tc.method, tc.action, res.Code, tc.status, res.Body.String())
		}
	}
	outside := filepath.Join(workspace, "private.txt")
	if err := os.WriteFile(outside, []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	external := req(http.MethodPost, thread.ID, "/file/grant", outside, "")
	var externalGrant ResourceTicket
	if err := json.Unmarshal(external.Body.Bytes(), &externalGrant); err != nil || external.Code != http.StatusOK {
		t.Fatalf("external grant = %d %s", external.Code, external.Body.String())
	}
	if raw := req(http.MethodGet, thread.ID, "/file", outside, externalGrant.Token); raw.Code != http.StatusOK || raw.Body.String() != "outside" {
		t.Fatalf("raw external file = %d %s", raw.Code, raw.Body.String())
	}
	t.Run("attachment namespace inside working directory", func(t *testing.T) {
		own, err := server.storeAttachment(other.ID, "own.txt", "text/plain", strings.NewReader(body), 1024)
		if err != nil {
			t.Fatal(err)
		}
		relative, err := filepath.Rel(workspace, own.ServerPath)
		if err != nil {
			t.Fatal(err)
		}
		res := req(http.MethodGet, other.ID, "/file", relative, "")
		var file sessionFileResponse
		if err := json.Unmarshal(res.Body.Bytes(), &file); err != nil || res.Code != http.StatusOK || !file.ReadOnly {
			t.Fatalf("relative attachment = %d %s", res.Code, res.Body.String())
		}
		if res := req(http.MethodPut, other.ID, "/file", relative, ""); res.Code != http.StatusForbidden {
			t.Fatalf("relative attachment write = %d %s", res.Code, res.Body.String())
		}
	})
	t.Run("symlinked attachment directory", func(t *testing.T) {
		dir := filepath.Dir(attachment.ServerPath)
		renamed := dir + "-moved"
		if err := os.Rename(dir, renamed); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := os.Rename(renamed, dir); err != nil {
				t.Error(err)
			}
		})
		if err := os.Symlink(renamed, dir); err != nil {
			if os.IsPermission(err) || runtime.GOOS == "windows" {
				t.Skipf("cannot create symlinks: %v", err)
			}
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := os.Remove(dir); err != nil {
				t.Error(err)
			}
		})
		if res := req(http.MethodGet, thread.ID, "/attachments/"+attachment.ID, path, ""); res.Code != http.StatusNotFound {
			t.Fatalf("attachment route followed directory symlink = %d %s", res.Code, res.Body.String())
		}
	})
}

func TestFileRevealProof(t *testing.T) {
	temp := t.TempDir()
	for _, name := range []string{"TMPDIR", "TEMP", "TMP"} {
		t.Setenv(name, temp)
	}
	const probe = "0123456789abcdef0123456789abcdef"
	dir := filepath.Join(temp, "jaz-file-access-"+probe)
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	secret := bytes.Repeat([]byte("x"), 32)
	if err := os.WriteFile(filepath.Join(dir, "probe"), secret, 0o600); err != nil {
		t.Fatal(err)
	}
	handler := (&Server{AuthKey: "file-key"}).Handler()
	const route = "/v1/local/file-reveal-proof/"
	for _, tc := range []struct {
		id, auth, body string
		status         int
	}{
		{probe, "Bearer file-key", fmt.Sprintf("%x", sha256.Sum256(secret)), http.StatusOK},
		{probe, "", "", http.StatusUnauthorized},
		{"..%2Fsecret", "Bearer file-key", "", http.StatusNotFound},
		{"fedcba9876543210fedcba9876543210", "Bearer file-key", "", http.StatusNotFound},
	} {
		req := httptest.NewRequest(http.MethodGet, route+tc.id, nil)
		req.Header.Set("Authorization", tc.auth)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != tc.status || (tc.body != "" && res.Body.String() != tc.body) {
			t.Errorf("proof %s = %d %q, want %d", tc.id, res.Code, res.Body.String(), tc.status)
		}
	}
	t.Run("symlinked probe directory", func(t *testing.T) {
		const alias = "abcdef0123456789abcdef0123456789"
		if err := os.Symlink(filepath.Base(dir), filepath.Join(temp, "jaz-file-access-"+alias)); err != nil {
			if os.IsPermission(err) || runtime.GOOS == "windows" {
				t.Skipf("cannot create symlinks: %v", err)
			}
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodGet, route+alias, nil)
		req.Header.Set("Authorization", "Bearer file-key")
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != http.StatusNotFound {
			t.Fatalf("symlinked probe = %d %q", res.Code, res.Body.String())
		}
	})
}
