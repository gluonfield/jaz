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
	"GET /v1/sessions":                         true,
	"GET /v1/sessions/{session}/voice/claude":  true,
	"POST /v1/sessions/{session}/assets/grant": true,
	"GET /v1/sessions/{session}/browser":       true,
	"POST /v1/sessions/{session}/browser":      true,
	"GET /v1/sessions/{session}/computer":      true,
	"GET /v1/usage/daily":                      true,
	"GET /v1/usage/models":                     true,
	"GET /v1/feed":                             true,
}

var workspaceAdapterPatterns = map[string]bool{
	"POST /v1/sessions":                     true,
	"POST /v1/sessions/":                    true,
	"GET /v1/sessions/":                     true,
	"GET /v1/auth/me":                       true,
	"GET /v1/models":                        true,
	"GET /v1/machines":                      true,
	"POST /v1/threads":                      true,
	"PATCH /v1/threads/{id}":                true,
	"DELETE /v1/threads/{id}":               true,
	"PUT /v1/threads/{id}/user-state":       true,
	"POST /v1/threads/{id}/turns":           true,
	"POST /v1/threads/{id}/steer":           true,
	"POST /v1/threads/{id}/cancel":          true,
	"GET /v1/threads/{id}/queue":            true,
	"POST /v1/threads/{id}/queue":           true,
	"GET /v1/threads/{id}/messages":         true,
	"GET /v1/spaces":                        true,
	"POST /v1/spaces":                       true,
	"GET /v1/spaces/{id}":                   true,
	"PATCH /v1/spaces/{id}":                 true,
	"DELETE /v1/spaces/{id}":                true,
	"GET /v1/spaces/{id}/files/content":     true,
	"PUT /v1/spaces/{id}/files/content":     true,
	"GET /v1/runs/{run_id}/files/{path...}": true,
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

func (s *Server) routeWorkspace(mux *http.ServeMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/") {
			_, pattern := mux.Handler(r)
			if !deviceRoute(r, pattern) && !workspaceAdapterPatterns[pattern] {
				if s.proxyCloud(w, r) {
					return
				}
			}
		}
		mux.ServeHTTP(w, r)
	})
}
