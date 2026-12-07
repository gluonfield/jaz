package app

import (
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	cloudapi "github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	projectsapi "github.com/gluonfield/jaz/backend/internal/httpapi/projects"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/projectoverview"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// projectRoutes serves one project contract: Local projects from this device
// and Cloud projects from the active Cloud workspace.
func projectRoutes(service *projects.Service, inst instructions.Store, cloud *cloudsync.Service, bridge machinebridge.Controller) server.Routes {
	active := func() string { return storage.LocalWorkspaceID }
	if cloud != nil {
		active = cloud.ActiveWorkspaceID
	}
	local := projectsapi.NewHandler(service, inst, active)
	remote := cloudapi.NewHandler(cloud)
	remoteProjects := cloudapi.NewProjectsHandler(cloud, bridge)
	syncedProxy := func(w http.ResponseWriter, r *http.Request) {
		remote.Proxy(w, r)
		cloud.TriggerSync()
	}
	route := workspaceRoute(active)
	return server.Routes{
		route("GET /v1/spaces", local.List, remote.ListSpaces),
		route("POST /v1/spaces", local.Create, remoteProjects.CreateSpace),
		route("GET /v1/spaces/{id}", local.Get, remoteProjects.GetSpace),
		route("PATCH /v1/spaces/{id}", local.Update, remoteProjects.PatchSpace),
		route("DELETE /v1/spaces/{id}", local.Delete, remoteProjects.DeleteSpace),
		route("GET /v1/spaces/{id}/files", local.ListFiles, remote.Proxy),
		route("DELETE /v1/spaces/{id}/files", local.DeleteFile, remote.Proxy),
		route("GET /v1/spaces/{id}/files/content", local.GetFile, remoteProjects.ProxyFileContent),
		route("PUT /v1/spaces/{id}/files/content", local.PutFile, remoteProjects.ProxyFileContent),
		route("POST /v1/spaces/{id}/files/mkdir", local.Mkdir, remote.Proxy),
		route("POST /v1/spaces/{id}/files/rename", local.RenameFile, remote.Proxy),
		route("GET /v1/instructions/{scope}/{scope_id}/{kind}", local.GetInstruction, remote.GetInstruction),
		route("PUT /v1/instructions/{scope}/{scope_id}/{kind}", local.PutInstruction, remote.PutInstruction),
		route("GET /v1/memory/pages", http.NotFound, remote.Proxy),
		route("GET /v1/memory/pages/{path...}", local.GetMemory, remote.Proxy),
		route("PUT /v1/memory/pages/{path...}", local.PutMemory, syncedProxy),
		route("GET /v1/memory/revisions/{path...}", http.NotFound, remote.Proxy),
		route("POST /v1/memory/rollback/page", http.NotFound, syncedProxy),
		route("GET /v1/memory/search", http.NotFound, remote.Proxy),
		route("GET /v1/memory/grep", http.NotFound, remote.Proxy),
		route("GET /v1/memory/export.tar.zst", http.NotFound, remote.Proxy),
		route("POST /v1/memory/import.tar.zst", http.NotFound, syncedProxy),
		route("GET /v1/memory/dream-runs", http.NotFound, remote.Proxy),
		route("POST /v1/memory/dream-runs", http.NotFound, remote.Proxy),
		route("POST /v1/memory/dream-runs/{id}/rollback", http.NotFound, syncedProxy),
		route("GET /v1/memory/stats", http.NotFound, remote.Proxy),
		{Pattern: "GET /v1/projects", Handler: http.HandlerFunc(local.LegacyList)},
		{Pattern: "POST /v1/projects", Handler: http.HandlerFunc(local.LegacyCreate)},
	}
}

// ProjectOverviewRoutes serve a project's live overview from the active
// workspace.
func ProjectOverviewRoutes(overview *projectoverview.Service, cloud *cloudsync.Service) server.Routes {
	local := &projectsapi.Overview{Service: overview}
	route := workspaceRoute(cloud.ActiveWorkspaceID)
	return server.Routes{
		route("GET /v1/spaces/{id}/overview", local.Get, cloudapi.NewHandler(cloud).Proxy),
		route("GET /v1/spaces/{id}/overview/events", local.Events, func(w http.ResponseWriter, r *http.Request) {
			if !cloud.ProxyActiveWorkspaceSSE(w, r) {
				httpapi.WriteError(w, http.StatusConflict, cloudsync.ErrWorkspaceChanged)
			}
		}),
	}
}

// workspaceRoute builds routes served by Local handlers while this device's
// workspace is active and by Cloud handlers otherwise.
func workspaceRoute(active func() string) func(pattern string, localHandler, cloudHandler http.HandlerFunc) server.Route {
	return func(pattern string, localHandler, cloudHandler http.HandlerFunc) server.Route {
		return server.Route{Pattern: pattern, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			workspace := active()
			if expected := r.Header.Get(cloudsync.WorkspaceHeader); expected != "" && expected != workspace {
				httpapi.WriteError(w, http.StatusConflict, cloudsync.ErrWorkspaceChanged)
				return
			}
			if workspace == storage.LocalWorkspaceID {
				localHandler(w, r)
				return
			}
			cloudHandler(w, r)
		})}
	}
}
