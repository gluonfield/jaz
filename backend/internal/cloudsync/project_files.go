package cloudsync

import (
	"io"
	"net/http"
	"net/url"
)

func (s *Service) ProxyProjectFileContent(w http.ResponseWriter, r *http.Request) bool {
	id := r.PathValue("id")
	if err := validatePathSegment(id); err != nil {
		writeProxyJSONError(w, http.StatusBadRequest, "invalid project ID")
		return true
	}
	acc, handled := s.proxyAccount(w, r)
	if acc.ID == "" {
		return handled
	}
	target := proxyURL(acc.BaseURL, "/v1/spaces/"+url.PathEscape(id)+"/files/content", r.URL.RawQuery)
	client := s.clientFor(acc.ID)
	token := s.latestToken(acc)
	send := func(token string) (*http.Response, error) {
		req, err := http.NewRequestWithContext(r.Context(), r.Method, target, r.Body)
		if err != nil {
			return nil, err
		}
		req.ContentLength = r.ContentLength
		req.Header.Set("Authorization", "Bearer "+token)
		for _, header := range []string{"Content-Type", "Range"} {
			if value := r.Header.Get(header); value != "" {
				req.Header.Set(header, value)
			}
		}
		return client.stream.Do(req)
	}

	var resp *http.Response
	var err error
	if r.Method == http.MethodPut {
		resp, err = send(token)
		if err == nil && resp.StatusCode == http.StatusUnauthorized {
			// Refresh for the next request. The caller owns the streamed body.
			_, _ = s.refreshAccountToken(r.Context(), acc.ID, token)
		}
	} else {
		resp, err = client.withSession(r.Context(), token, send)
	}
	if err != nil {
		writeProxyJSONError(w, http.StatusBadGateway, "cloud file request failed")
		return true
	}
	defer resp.Body.Close()
	if cloudSessionRejected(w, resp) {
		return true
	}

	for _, header := range []string{"Content-Type", "Content-Disposition", "Accept-Ranges", "Content-Range", "ETag", "X-ProjectFS-Total-Size"} {
		if value := resp.Header.Get(header); value != "" {
			w.Header().Set(header, value)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	body := io.Reader(resp.Body)
	if resp.StatusCode >= http.StatusMultipleChoices {
		body = io.LimitReader(body, maxProxyResponseBytes)
	} else if length := resp.Header.Get("Content-Length"); length != "" {
		w.Header().Set("Content-Length", length)
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, body)
	return true
}
