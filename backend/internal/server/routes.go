package server

import (
	"context"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/api"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi/storageusage"
	"github.com/gluonfield/jaz/backend/internal/serverconfig"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Server) Handler() http.Handler {
	mux := workspaceMux{ServeMux: http.NewServeMux(), adapters: make(map[string]bool)}
	localStorage := storageusage.New(s.Root, s.worktreePruner())
	mux.HandleFunc("GET /v1/local/storage", localStorage)
	mux.HandleFunc("POST /v1/local/storage", localStorage)
	mux.HandleFunc("GET /health", s.handleHealth)
	mux.HandleFunc("GET /.well-known/jaz-server", s.handleServerDiscovery)
	mux.HandleFunc("GET /v1/auth/check", s.handleAuthCheck)
	mux.HandleFunc("GET /v1/local/file-reveal-proof/{probe}", handleFileRevealProof)
	mux.handleAdapter("GET /v1/sessions/", s.handleGetSession)
	mux.HandleFunc("GET /v1/sessions/{session}/assets/{rel...}", s.handleSessionAssetUnauthorized)
	mux.HandleFunc("POST /v1/sessions/{session}/assets/grant", s.handleGrantSessionAsset)
	mux.HandleFunc("POST /v1/sessions/{session}/side-chat", s.handleSessionSideChat)
	mux.HandleFunc("PUT /v1/sessions/{session}/file", s.handleWriteSessionFile)
	mux.handleAdapter("POST /v1/sessions/{session}/file/grant", s.handleGrantSessionFile)
	mux.handleAdapter("POST /v1/sessions/", s.handleSessionAction)
	s.mountCanonicalThreads(mux)
	for _, route := range s.Routes {
		if route.WorkspaceAdapter {
			mux.handleAdapter(route.Pattern, route.Handler.ServeHTTP)
		} else {
			mux.Handle(route.Pattern, route.Handler)
		}
	}
	mux.HandleFunc("GET /v1/loops", s.handleListLoops)
	mux.HandleFunc("POST /v1/loops", s.handleCreateLoop)
	mux.HandleFunc("/v1/loops/", s.handleLoopAction)
	mux.HandleFunc("GET /v1/onboarding/state", s.handleOnboardingState)
	mux.HandleFunc("/v1/onboarding", s.handleOnboarding)
	mux.HandleFunc("/v1/settings/agents", s.handleAgentSettings)
	mux.HandleFunc("GET /v1/acp/agents", s.handleListACPAgents)
	mux.HandleFunc("POST /v1/acp/agents/{agent}/prepare", s.handlePrepareACPAgent)
	mux.HandleFunc("POST /v1/acp/agents/{agent}/auth/login", s.handleStartACPAuthLogin)
	mux.HandleFunc("POST /v1/acp/agents/{agent}/auth/disconnect", s.handleDisconnectACPAuth)
	mux.HandleFunc("GET /v1/acp/auth-logins/", s.handleGetACPAuthLogin)
	mux.HandleFunc("POST /v1/acp/auth-logins/{id}/input", s.handleACPAuthLoginInput)
	searchHandler := api.NewThreadSearchHandler(s.Threads)
	mux.HandleFunc("GET /v1/search/threads", func(w http.ResponseWriter, r *http.Request) {
		if s.activeWorkspaceID() != storage.LocalWorkspaceID {
			writeError(w, http.StatusServiceUnavailable, cloudsync.ErrNotConnected)
			return
		}
		searchHandler.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /v1/filesystem/dirs", s.handleListFilesystemDirs)
	mux.HandleFunc("GET /v1/workspace/files", s.handleListWorkspaceFiles)
	mux.HandleFunc("GET /v1/skills", s.handleListSkills)
	mux.HandleFunc("GET /v1/mcp/servers", s.handleListMCPServers)
	mux.HandleFunc("POST /v1/mcp/servers", s.handleCreateMCPServer)
	mux.HandleFunc("GET "+mcpOAuthCallbackPath, s.handleMCPOAuthCallback)
	mux.HandleFunc("PUT /v1/mcp/servers/", s.handleMCPServerAction)
	mux.HandleFunc("DELETE /v1/mcp/servers/", s.handleMCPServerAction)
	mux.HandleFunc("POST /v1/mcp/servers/", s.handleMCPServerAction)
	mux.HandleFunc("GET /v1/providers", s.handleListProviders)
	mux.HandleFunc("GET /v1/providers/status", s.handleProviderStatuses)
	mux.HandleFunc("POST /v1/providers", s.handleCreateProvider)
	mux.HandleFunc("GET /v1/providers/{id}/status", s.handleProviderStatus)
	mux.HandleFunc("PUT /v1/providers/", s.handleProviderAction)
	mux.HandleFunc("DELETE /v1/providers/", s.handleProviderAction)
	mux.HandleFunc("GET /v1/agent/files", s.handleListAgentFiles)
	mux.HandleFunc("PUT /v1/agent/files/{name}", s.handleWriteAgentFile)
	mux.HandleFunc("POST /v1/audio/transcribe", s.handleTranscribe)
	mux.HandleFunc("POST /v1/audio/speak", s.handleSpeak)
	mux.HandleFunc("GET /v1/memory", s.handleMemoryStatus)
	mux.HandleFunc("PUT /v1/memory", s.handleMemoryUpdate)
	mux.HandleFunc("PUT /v1/memory/horizons/{name}", s.handleMemoryHorizon)
	mux.HandleFunc("POST /v1/memory/reindex", s.handleMemoryReindex)
	mux.HandleFunc("POST /v1/memory/dream", s.handleMemoryDream)
	mux.Handle(serverconfig.JazToolsMCPPath, s.jazToolsHandler())
	mux.Handle(serverconfig.JazToolsMCPCompatPath, s.jazToolsHandler())
	mux.Handle(serverconfig.JazmemMCPPath, s.memoryMCPHandler())
	mux.Handle(serverconfig.MCPProxyPath, s.mcpProxyHandler())
	mux.Handle("/jazmem/", http.StripPrefix("/jazmem", s.memoryAPIHandler()))
	authed := withCORS(withGzip(s.withAuth(s.withWorkspaceRequests(s.routeWorkspace(mux)))), append([]string{serverconfig.ClientBaseURL(s.ServerConfig)}, s.ServerConfig.AllowedOrigins...)...)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for _, route := range s.PublicRoutes {
			if route.Match(r) {
				s.withWorkspaceRequests(route.Handler).ServeHTTP(w, r)
				return
			}
		}
		if sessionRef, rel, ok := parseSessionAssetRequest(r); ok {
			s.handleGrantedSessionAsset(w, r, sessionRef, rel)
			return
		}
		authed.ServeHTTP(w, r)
	})
}

func (s *Server) withWorkspaceRequests(handler http.Handler) http.Handler {
	workspace, ok := s.Cloud.(interface {
		WorkspaceRequestContext(context.Context, string) (context.Context, context.CancelFunc, error)
	})
	if !ok {
		return handler
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if strings.HasPrefix(path, "/v1/cloud/") || (!strings.HasPrefix(path, "/v1/") && !strings.HasPrefix(path, "/app-content/")) {
			handler.ServeHTTP(w, r)
			return
		}
		ctx, release, err := workspace.WorkspaceRequestContext(r.Context(), r.Header.Get(cloudsync.WorkspaceHeader))
		if err != nil {
			writeError(w, http.StatusConflict, err)
			return
		}
		defer release()
		handler.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, healthResponse{
		OK:           true,
		AuthRequired: s.AuthKey != "",
		Capabilities: healthCapabilities{
			SessionFileRead: true,
		},
	})
}

func (s *Server) handleServerDiscovery(w http.ResponseWriter, r *http.Request) {
	auth := "none"
	if s.AuthKey != "" {
		auth = "bearer"
	}
	writeJSON(w, http.StatusOK, serverDiscoveryResponse{
		OK:   true,
		Mode: "local",
		Auth: auth,
		Capabilities: discoveryCapabilities{
			healthCapabilities: healthCapabilities{SessionFileRead: true},
			Pagination:         true, SSEResume: true, CreateWithInitialMessage: true, QueueMutations: true, GitDiff: true, MessageReactions: true,
			ThreadSearch: true, MessageReplies: true, Voice: true, Swarm: true, ThreadPluginViews: true, Feed: true,
		},
	})
}

type healthResponse struct {
	OK           bool               `json:"ok"`
	AuthRequired bool               `json:"auth_required"`
	Capabilities healthCapabilities `json:"capabilities"`
}

type serverDiscoveryResponse struct {
	OK           bool                  `json:"ok"`
	Mode         string                `json:"mode"`
	Auth         string                `json:"auth"`
	OIDCLoginURL string                `json:"oidc_login_url,omitempty"`
	Capabilities discoveryCapabilities `json:"capabilities"`
}

type healthCapabilities struct {
	SessionFileRead bool `json:"session_file_read"`
}

type discoveryCapabilities struct {
	healthCapabilities
	Pagination               bool `json:"pagination"`
	SSEResume                bool `json:"sse_resume"`
	CreateWithInitialMessage bool `json:"create_with_initial_message"`
	QueueMutations           bool `json:"queue_mutations"`
	GitDiff                  bool `json:"git_diff"`
	MessageReactions         bool `json:"message_reactions"`
	ThreadSearch             bool `json:"thread_search"`
	MessageReplies           bool `json:"message_replies"`
	Voice                    bool `json:"voice"`
	Swarm                    bool `json:"swarm"`
	ThreadPluginViews        bool `json:"thread_plugin_views"`
	Feed                     bool `json:"feed"`
}
