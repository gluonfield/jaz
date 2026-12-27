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
	route := workspaceRoute(active)
	return server.Routes{
		route("GET /v1/spaces", local.List, remote.ListSpaces),
		route("POST /v1/spaces", local.Create, remoteProjects.CreateSpace),
		route("GET /v1/spaces/{id}", local.Get, remoteProjects.GetSpace),
		route("GET /v1/spaces/{id}/atlas/events", local.AtlasEvents, http.NotFound),
		route("GET /v1/threads/{thread}/atlas/events", local.AtlasEvents, http.NotFound),
		route("GET /v1/spaces/{id}/start-folder", local.StartFolder, http.NotFound),
		route("PATCH /v1/spaces/{id}", local.Update, remoteProjects.PatchSpace),
		route("DELETE /v1/spaces/{id}", local.Delete, remoteProjects.DeleteSpace),
		{Pattern: "GET /v1/spaces/{id}/files", Handler: http.HandlerFunc(local.ListFiles)},
		{Pattern: "DELETE /v1/spaces/{id}/files", Handler: http.HandlerFunc(local.DeleteFile)},
		route("GET /v1/spaces/{id}/files/content", local.GetFile, remoteProjects.ProxyFileContent),
		route("PUT /v1/spaces/{id}/files/content", local.PutFile, remoteProjects.ProxyFileContent),
		route("GET /v1/bots/{id}/project/files/content", http.NotFound, remoteProjects.ProxyFileContent),
		route("PUT /v1/bots/{id}/project/files/content", http.NotFound, remoteProjects.ProxyFileContent),
		{Pattern: "POST /v1/spaces/{id}/files/mkdir", Handler: http.HandlerFunc(local.Mkdir)},
		{Pattern: "POST /v1/spaces/{id}/files/rename", Handler: http.HandlerFunc(local.RenameFile)},
		route("GET /v1/instructions/{scope}/{scope_id}/{kind}", local.GetInstruction, remote.GetInstruction),
		route("PUT /v1/instructions/{scope}/{scope_id}/{kind}", local.PutInstruction, remote.PutInstruction),
		{Pattern: "GET /v1/memory/pages/{path...}", Handler: http.HandlerFunc(local.GetMemory)},
		{Pattern: "PUT /v1/memory/pages/{path...}", Handler: http.HandlerFunc(local.PutMemory)},
		{Pattern: "GET /v1/projects", Handler: http.HandlerFunc(local.LegacyList)},
		{Pattern: "POST /v1/projects", Handler: http.HandlerFunc(local.LegacyCreate)},
	}
}

// ProjectOverviewRoutes serve a project's live overview from the active
// workspace.
func ProjectOverviewRoutes(overview *projectoverview.Service) server.Routes {
	local := &projectsapi.Overview{Service: overview}
	return server.Routes{
		{Pattern: "GET /v1/spaces/{id}/overview", Handler: http.HandlerFunc(local.Get)},
		{Pattern: "GET /v1/spaces/{id}/overview/events", Handler: http.HandlerFunc(local.Events)},
	}
}

// workspaceRoute builds routes served by Local handlers while this device's
// workspace is active and by Cloud handlers otherwise.
func workspaceRoute(active func() string) func(pattern string, localHandler, cloudHandler http.HandlerFunc) server.Route {
	return func(pattern string, localHandler, cloudHandler http.HandlerFunc) server.Route {
		return server.Route{Pattern: pattern, WorkspaceAdapter: true, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
