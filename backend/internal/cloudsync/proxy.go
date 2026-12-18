package cloudsync

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

const (
	maxProxyRequestBytes    int64 = 4 << 20
	maxAppDraftProxyBytes   int64 = 32 << 20
	maxProxyResponseBytes   int64 = 16 << 20
	maxAppContentProxyBytes int64 = 25 << 20
	maxMemoryImportBytes    int64 = 128 << 20
)

func cleanProxyPath(raw string) (string, error) {
	if !strings.HasPrefix(raw, "/v1/") || strings.ContainsAny(raw, "\\\x00\r\n") {
		return "", ErrInvalidPath
	}
	return escapeProxySegments(raw)
}

func cleanAppContentProxyPath(raw string) (string, error) {
	if !strings.HasPrefix(raw, "/app-content/") || strings.ContainsAny(raw, "\\\x00\r\n") {
		return "", ErrInvalidPath
	}
	return escapeProxySegments(raw)
}

func escapeProxySegments(raw string) (string, error) {
	parts := strings.Split(strings.TrimPrefix(raw, "/"), "/")
	escaped := make([]string, len(parts))
	for i, seg := range parts {
		if err := validatePathSegment(seg); err != nil {
			return "", ErrInvalidPath
		}
		escaped[i] = url.PathEscape(seg)
	}
	return "/" + strings.Join(escaped, "/"), nil
}

func proxyURL(origin string, u *url.URL) (string, error) {
	path, err := cleanProxyPath(u.Path)
	if err != nil {
		return "", err
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return "", ErrInvalidPath
	}
	for key := range query {
		if strings.EqualFold(key, "ticket") {
			delete(query, key)
		}
	}
	target := origin + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	return target, nil
}

func writeProxyJSONError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// WorkspaceHeader names the workspace a client request was made for, so a
// request is refused once another workspace is active instead of reaching it.
const WorkspaceHeader = "X-Jaz-Cloud-Workspace"

type preparedProxy struct {
	acc storage.CloudAccount
	url string
	raw []byte
	sse bool
}

func copyHeaders(dst, src http.Header, keys ...string) {
	for _, key := range keys {
		if values := src.Values(key); len(values) != 0 {
			dst[http.CanonicalHeaderKey(key)] = values
		}
	}
}

func copyReadHeaders(dst, src http.Header) {
	copyHeaders(dst, src, "Range", "If-Range", "If-Match", "If-None-Match", "If-Modified-Since", "If-Unmodified-Since")
}

func newProxyRequest(r *http.Request, target, token string, body io.Reader) (*http.Request, error) {
	req, err := http.NewRequestWithContext(r.Context(), r.Method, target, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	copyReadHeaders(req.Header, r.Header)
	copyHeaders(req.Header, r.Header, "Accept", "Content-Type", "Last-Event-ID")
	return req, nil
}

func (s *Service) proxyAccount(w http.ResponseWriter, r *http.Request) (storage.CloudAccount, bool) {
	s.mu.RLock()
	id := s.activeWorkspaceID
	acc := s.accounts[id].CloudAccount
	s.mu.RUnlock()
	if expected := r.Header.Get(WorkspaceHeader); expected != "" && expected != id {
		writeProxyJSONError(w, http.StatusConflict, ErrWorkspaceChanged.Error())
		return storage.CloudAccount{}, true
	}
	if id == LocalWorkspaceID {
		return storage.CloudAccount{}, false
	}
	if acc.Token == "" {
		writeProxyJSONError(w, http.StatusUnauthorized, ErrNotConnected.Error())
		return storage.CloudAccount{}, true
	}
	return acc, true
}

func (s *Service) prepareProxy(w http.ResponseWriter, r *http.Request, sse bool) (*preparedProxy, bool) {
	acc, handled := s.proxyAccount(w, r)
	if acc.ID == "" {
		return nil, handled
	}
	target, err := proxyURL(acc.BaseURL, r.URL)
	if err != nil {
		writeProxyJSONError(w, http.StatusBadRequest, "invalid cloud request path")
		return nil, true
	}
	var raw []byte
	if r.Body != nil && (r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch || r.Method == http.MethodDelete) {
		limit := maxProxyRequestBytes
		switch r.URL.Path {
		case "/v1/apps/drafts":
			limit = maxAppDraftProxyBytes
		case "/v1/memory/import.tar.zst":
			limit = maxMemoryImportBytes
		}
		raw, err = io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
		if err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				writeProxyJSONError(w, http.StatusRequestEntityTooLarge, "request body too large")
			} else {
				writeProxyJSONError(w, http.StatusBadRequest, "failed to read request body")
			}
			return nil, true
		}
	}
	return &preparedProxy{acc: acc, url: target, raw: raw, sse: sse}, true
}

// ProxyActiveWorkspace transparently forwards a request to the active Cloud
// workspace when one is selected, returning false immediately for Local mode.
func (s *Service) ProxyActiveWorkspace(w http.ResponseWriter, r *http.Request) bool {
	sse := strings.Contains(r.Header.Get("Accept"), "text/event-stream") ||
		r.Header.Get("Last-Event-ID") != "" ||
		r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/events") && r.URL.Path != "/v1/usage/events"
	prepared, handled := s.prepareProxy(w, r, sse)
	if prepared == nil {
		return handled
	}
	return s.forwardProxy(w, r, prepared, nil)
}

func (s *Service) forwardProxy(w http.ResponseWriter, r *http.Request, prepared *preparedProxy, onResponse func(*http.Response)) bool {
	client := s.clientFor(prepared.acc.ID)
	resp, err := client.withSession(r.Context(), s.latestToken(prepared.acc), func(token string) (*http.Response, error) {
		req, err := newProxyRequest(r, prepared.url, token, bytes.NewReader(prepared.raw))
		if err != nil {
			return nil, err
		}
		if prepared.sse {
			if req.Header.Get("Accept") == "" {
				req.Header.Set("Accept", "text/event-stream")
			}
			return client.stream.Do(req)
		}
		return client.http.Do(req)
	})
	if err != nil {
		writeProxyJSONError(w, http.StatusBadGateway, "cloud request failed")
		return true
	}
	defer resp.Body.Close()
	if onResponse != nil {
		onResponse(resp)
	}
	copyHeaders(w.Header(), resp.Header, "Cache-Control", "X-Content-Type-Options", "Content-Security-Policy",
		"Retry-After", "Server-Timing", "X-Jaz-Voice-Provider", "X-Jaz-Voice-Name", "X-Jaz-Swarm")
	WriteProxyResponse(w, resp)
	return true
}

func WriteProxyResponse(w http.ResponseWriter, resp *http.Response) {
	// A 401 coded "unauthorized" means the local key was rejected. Keep Cloud's 401 distinct.
	if resp.StatusCode == http.StatusUnauthorized {
		writeProxyJSONError(w, http.StatusUnauthorized, ErrNotConnected.Error())
		return
	}
	copyHeaders(w.Header(), resp.Header, "Content-Type", "Content-Encoding", "Content-Disposition",
		"ETag", "Last-Modified", "Accept-Ranges", "Content-Range", "X-ProjectFS-Total-Size")
	body := io.Reader(resp.Body)
	if resp.StatusCode >= http.StatusMultipleChoices {
		body = io.LimitReader(body, maxProxyResponseBytes)
	} else {
		copyHeaders(w.Header(), resp.Header, "Content-Length")
	}
	w.WriteHeader(resp.StatusCode)
	if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		flush := http.NewResponseController(w).Flush
		_ = flush()
		_, _ = io.Copy(proxyStreamWriter{w: w, flush: flush}, body)
		return
	}
	_, _ = io.Copy(w, body)
}

// ProxyActiveWorkspaceAppContent forwards ticket-authenticated GET/HEAD
// /app-content/* requests to the active Cloud workspace without attaching
// Cloud session bearer tokens or cookies.
func (s *Service) ProxyActiveWorkspaceAppContent(w http.ResponseWriter, r *http.Request) bool {
	acc, handled := s.proxyAccount(w, r)
	if acc.ID == "" {
		return handled
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeProxyJSONError(w, http.StatusMethodNotAllowed, "only GET and HEAD are allowed on app content endpoints")
		return true
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("Service-Worker")), "script") {
		writeProxyJSONError(w, http.StatusForbidden, "service worker registration is forbidden on app content origin")
		return true
	}
	cleanPath, err := cleanAppContentProxyPath(r.URL.Path)
	if err != nil {
		writeProxyJSONError(w, http.StatusBadRequest, "invalid app content path")
		return true
	}
	target := acc.BaseURL + cleanPath
	if ticket := strings.TrimSpace(r.URL.Query().Get("ticket")); ticket != "" {
		target += "?ticket=" + url.QueryEscape(ticket)
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, target, nil)
	if err != nil {
		writeProxyJSONError(w, http.StatusBadRequest, "invalid app content request")
		return true
	}
	copyReadHeaders(req.Header, r.Header)
	if hdrTicket := strings.TrimSpace(r.Header.Get("X-Jaz-App-Ticket")); hdrTicket != "" {
		req.Header.Set("X-Jaz-App-Ticket", hdrTicket)
	}
	resp, err := s.client.http.Do(req)
	if err != nil {
		writeProxyJSONError(w, http.StatusBadGateway, "cloud app content request failed")
		return true
	}
	defer resp.Body.Close()

	w.Header().Del("Set-Cookie")
	w.Header().Del("Access-Control-Allow-Credentials")
	if resp.ContentLength > maxAppContentProxyBytes {
		writeProxyJSONError(w, http.StatusBadGateway, "app content too large")
		return true
	}
	copyHeaders(w.Header(), resp.Header, "Content-Type", "Content-Encoding", "Content-Length",
		"ETag", "Last-Modified", "Accept-Ranges", "Content-Range", "Content-Security-Policy",
		"X-Robots-Tag", "Referrer-Policy", "X-Content-Type-Options", "Cache-Control", "X-Jaz-App-Bundle-SHA256")
	if w.Header().Get("Content-Security-Policy") == "" {
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src 'none'")
	}
	w.WriteHeader(resp.StatusCode)
	if r.Method != http.MethodHead && resp.StatusCode != http.StatusNoContent {
		_, _ = io.Copy(w, io.LimitReader(resp.Body, maxAppContentProxyBytes))
	}
	return true
}

type proxyStreamWriter struct {
	w     io.Writer
	flush func() error
}

func (w proxyStreamWriter) Write(p []byte) (int, error) {
	n, err := w.w.Write(p)
	if err == nil {
		err = w.flush()
	}
	return n, err
}
