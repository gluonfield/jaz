package coordinator

import (
	"context"
	_ "embed"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/skills"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	"github.com/gluonfield/jaz/protocol/prompt"
)

type ConnectionSource interface {
	AgentConnections(context.Context) ([]connections.AgentConnection, error)
}

type AgentNameSource interface {
	EnabledAgentNames() ([]string, error)
}

type Builder struct {
	root               string
	workspace          string
	memoryRoot         string
	memoryEnabled      func() bool
	browserEnabled     func() bool
	pluginFilter       func(string) bool
	pluginsDir         func() string
	connections        ConnectionSource
	agents             AgentNameSource
	instructions       instructions.Store
	cloud              *CloudScope
	cloudScopeProvider func(context.Context) *CloudScope
}

func NewBuilder(root, workspace, memoryRoot string, memoryEnabled func() bool) *Builder {
	return &Builder{root: root, workspace: workspace, memoryRoot: memoryRoot, memoryEnabled: memoryEnabled}
}

func (b *Builder) WithConnections(connections ConnectionSource) *Builder {
	b.connections = connections
	return b
}

func (b *Builder) WithAgents(agents AgentNameSource) *Builder {
	b.agents = agents
	return b
}

func (b *Builder) WithBrowserEnabled(enabled func() bool) *Builder {
	b.browserEnabled = enabled
	return b
}

func (b *Builder) WithPluginFilter(allow func(string) bool) *Builder {
	b.pluginFilter = allow
	return b
}

func (b *Builder) WithPluginsDir(dir func() string) *Builder {
	b.pluginsDir = dir
	return b
}

func (b *Builder) activePluginsDir() string {
	if b.pluginsDir != nil {
		return b.pluginsDir()
	}
	return ""
}

func (b *Builder) WithInstructions(store instructions.Store) *Builder {
	b.instructions = store
	return b
}

func (b *Builder) WithCloud(scope CloudScope) *Builder {
	copyScope := scope
	b.cloud = &copyScope
	return b
}

func (b *Builder) WithCloudScopeProvider(provider func(context.Context) *CloudScope) *Builder {
	b.cloudScopeProvider = provider
	return b
}

//go:embed atlas.md
var atlasGuide string

func platformPrefix(ctx context.Context, surface visualize.Surface, runtime prompt.Runtime) string {
	if surface == visualize.SurfaceAtlas {
		return prompt.Prefix(promptRole(ctx), prompt.Chat, runtime) + "\n\n" + atlasGuide
	}
	return prompt.Prefix(promptRole(ctx), prompt.Surface(surface), runtime)
}

func (b *Builder) SystemPromptForContext(ctx context.Context, surface visualize.Surface) (string, error) {
	return platformPrefix(ctx, surface, prompt.Direct), nil
}

func (b *Builder) ACPPromptForContext(ctx context.Context, surface string) (string, error) {
	return platformPrefix(ctx, visualize.Surface(surface), prompt.ACP), nil
}

func (b *Builder) TurnContext(ctx context.Context, cwd, surface string) (prompt.Sections, error) {
	return b.turnContextAt(ctx, cwd, surface, time.Now())
}

func (b *Builder) turnContextAt(ctx context.Context, cwd, surface string, now time.Time) (prompt.Sections, error) {
	cloud := b.cloud
	if cloud == nil && b.cloudScopeProvider != nil {
		cloud = b.cloudScopeProvider(ctx)
	}
	cwd = strings.TrimSpace(cwd)
	if cwd == "" {
		cwd = strings.TrimSpace(b.workspace)
	}
	if cwd == "" && cloud == nil {
		cwd = defaultWorkspace(b.root)
	}
	catalog, err := skills.LoadForWorkspaceWithPluginsDir(b.root, cwd, b.activePluginsDir(), b.pluginFilter)
	if err != nil {
		return nil, err
	}
	memoryRoot := b.memoryRootForContext(ctx, cloud)
	var agentConns []connections.AgentConnection
	if cloud == nil && !isCloudWorkspaceContext(ctx) {
		agentConns, err = b.agentConnections(ctx, memoryRoot)
		if err != nil {
			return nil, err
		}
	}
	agents := b.agentNames()
	runtimeWorkspace := ""
	if cloud == nil && !isCloudWorkspaceContext(ctx) {
		runtimeWorkspace = b.runtimeWorkspace()
	}
	return platformContext(ctx, b.root, cwd, runtimeWorkspace, memoryRoot, catalog.PromptForContext(ctx), agentConns, agents, b.browserToolsEnabled(), visualize.NormalizeSurface(surface), now, b.instructions, cloud)
}

func (b *Builder) browserToolsEnabled() bool {
	return b.browserEnabled != nil && b.browserEnabled()
}

func isCloudWorkspaceContext(ctx context.Context) bool {
	ws := sessioncontext.WorkspaceID(ctx)
	return ws != "" && ws != storage.LocalWorkspaceID
}

func (b *Builder) memoryRootForContext(ctx context.Context, cloud *CloudScope) string {
	if cloud != nil || isCloudWorkspaceContext(ctx) {
		return ""
	}
	return b.memoryRootForPrompt()
}

func (b *Builder) memoryRootForPrompt() string {
	if b.memoryEnabled != nil && !b.memoryEnabled() {
		return ""
	}
	return b.memoryRoot
}

func (b *Builder) runtimeWorkspace() string {
	workspace := strings.TrimSpace(b.workspace)
	if workspace == "" {
		return defaultWorkspace(b.root)
	}
	return workspace
}

func (b *Builder) agentConnections(ctx context.Context, memoryRoot string) ([]connections.AgentConnection, error) {
	if b.connections == nil || strings.TrimSpace(memoryRoot) == "" {
		return nil, nil
	}
	return b.connections.AgentConnections(ctx)
}

func (b *Builder) agentNames() []string {
	if b.agents == nil {
		return nil
	}
	names, err := b.agents.EnabledAgentNames()
	if err != nil {
		return nil
	}
	return names
}
