package server

import (
	"net/http"
	"strings"
)

var deviceRoutePrefixes = []string{
	"/v1/cloud/",
	"/v1/local/",
	"/v1/onboarding",
	"/v1/filesystem/",
	"/v1/workspace/files",
	"/v1/settings/agents",
	"/v1/providers",
	"/v1/model-providers/",
	"/v1/acp/agents",
	"/v1/acp/auth-logins/",
	"/v1/browser",
	"/v1/computer",
	"/v1/preview/",
	"/v1/voice/desktop",
	"/v1/voice/claude/",
	"/v1/plugins/qr/",
	"/v1/plugins/whatsapp",
	"/v1/plugins/telegram",
	"/v1/mobile/",
	"/v1/notifications/stream",
}

var deviceRoutePatterns = map[string]bool{
	"GET /v1/auth/check":                       true,
	"GET /v1/sessions/{session}/voice/claude":  true,
	"POST /v1/sessions/{session}/assets/grant": true,
	"GET /v1/sessions/{session}/browser":       true,
	"POST /v1/sessions/{session}/browser":      true,
	"GET /v1/sessions/{session}/computer":      true,
	"GET /v1/usage/daily":                      true,
	"GET /v1/usage/models":                     true,
	"GET /v1/feed":                             true,
}

type workspaceMux struct {
	*http.ServeMux
	adapters map[string]bool
}

func (mux workspaceMux) handleAdapter(pattern string, handler http.HandlerFunc) {
	mux.adapters[pattern] = true
	mux.HandleFunc(pattern, handler)
}

func deviceRoute(r *http.Request, pattern string) bool {
	if deviceRoutePatterns[pattern] || publicOAuthCallback(r) {
		return true
	}
	for _, prefix := range deviceRoutePrefixes {
		if r.URL.Path == prefix || strings.HasPrefix(r.URL.Path, strings.TrimSuffix(prefix, "/")+"/") {
			return true
		}
	}
	return false
}

func (s *Server) routeWorkspace(mux workspaceMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/threads/local-leases" || strings.Contains(r.URL.Path, "/local-turns/") || strings.HasSuffix(r.URL.Path, "/local-turns") {
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/v1/") {
			_, pattern := mux.Handler(r)
			if !deviceRoute(r, pattern) && !mux.adapters[pattern] && s.proxyCloud(w, r) {
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}
