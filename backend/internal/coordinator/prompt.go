package coordinator

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/canvas"
	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/templates/jazplatform"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	"github.com/gluonfield/jaz/protocol/prompt"
)

// PromptFiles are editable personal files. BOTS.md is loaded only by bot chats.
var PromptFiles = []string{"AGENTS.md", "BOTS.md"}

type CloudScope struct {
	OrgID  string
	UserID string
	BotID  string
}

type cloudScopeKey struct{}

func WithCloudScope(ctx context.Context, scope CloudScope) context.Context {
	return context.WithValue(ctx, cloudScopeKey{}, scope)
}

func CloudScopeFromContext(ctx context.Context) (CloudScope, bool) {
	scope, ok := ctx.Value(cloudScopeKey{}).(CloudScope)
	return scope, ok
}

func mergeCloudScope(base *CloudScope, ctx context.Context) *CloudScope {
	fromCtx, hasCtx := CloudScopeFromContext(ctx)
	if base == nil && !hasCtx {
		return nil
	}
	var merged CloudScope
	if base != nil {
		merged = *base
	}
	if hasCtx {
		if fromCtx.OrgID != "" {
			merged.OrgID = fromCtx.OrgID
		}
		if fromCtx.UserID != "" {
			merged.UserID = fromCtx.UserID
		}
		if fromCtx.BotID != "" {
			merged.BotID = fromCtx.BotID
		}
	}
	return &merged
}

func defaultWorkspace(root string) string {
	root = strings.TrimSpace(root)
	if root == "" {
		return "~/.jaz/workspaces/default"
	}
	return filepath.Join(root, "workspaces", "default")
}

type loadedInstructions struct {
	agents string
	bots   string
	cloud  *jazplatform.CloudInstructions
}

func loadPromptInstructions(ctx context.Context, inst instructions.Store, cloud *CloudScope, isBot bool) (loadedInstructions, error) {
	if cloud == nil {
		agents, err := readInstruction(ctx, inst, instructions.Key{Scope: instructions.ScopeUser, Kind: instructions.KindAgents})
		if err != nil {
			return loadedInstructions{}, err
		}
		var botText string
		if isBot {
			botText, err = readInstruction(ctx, inst, instructions.Key{Scope: instructions.ScopeUser, Kind: instructions.KindBots})
			if err != nil {
				return loadedInstructions{}, err
			}
		}
		return loadedInstructions{agents: agents, bots: botText}, nil
	}
	var orgAgents string
	var err error
	if cloud.OrgID != "" {
		orgAgents, err = readInstruction(ctx, inst, instructions.Key{
			OrgID:   cloud.OrgID,
			Scope:   instructions.ScopeOrg,
			ScopeID: cloud.OrgID,
			Kind:    instructions.KindAgents,
		})
		if err != nil {
			return loadedInstructions{}, err
		}
	}
	agents, err := readInstruction(ctx, inst, instructions.Key{
		OrgID:   cloud.OrgID,
		Scope:   instructions.ScopeUser,
		ScopeID: cloud.UserID,
		Kind:    instructions.KindAgents,
	})
	if err != nil {
		return loadedInstructions{}, err
	}
	var botText string
	if isBot {
		botKey := instructions.Key{OrgID: cloud.OrgID, Scope: instructions.ScopeUser, ScopeID: cloud.UserID, Kind: instructions.KindBots}
		if cloud.BotID != "" {
			botKey = instructions.Key{OrgID: cloud.OrgID, Scope: instructions.ScopeBot, ScopeID: cloud.BotID, Kind: instructions.KindBots}
		}
		botText, err = readInstruction(ctx, inst, botKey)
		if err != nil {
			return loadedInstructions{}, err
		}
	}
	return loadedInstructions{
		agents: agents,
		bots:   botText,
		cloud: &jazplatform.CloudInstructions{
			HasOrg:    cloud.OrgID != "",
			OrgAgents: orEmpty(orgAgents),
		},
	}, nil
}

// projectData loads the project the session belongs to, the same way for
// Local and Cloud projects. A project deleted since adds nothing.
func projectData(ctx context.Context, root string, inst instructions.Store, cloud *CloudScope) (*jazplatform.ProjectData, error) {
	id := sessioncontext.SpaceID(ctx)
	if id == "" {
		return nil, nil
	}
	key := instructions.Key{Scope: instructions.ScopeSpace, ScopeID: id, Kind: instructions.KindAgents}
	data := &jazplatform.ProjectData{}
	if cloud != nil {
		key.OrgID = cloud.OrgID
	} else {
		dir := filepath.Join(runtimefiles.New(root).Projects, id)
		data.MemoryPath = filepath.Join(dir, "SHORT_TERM.md")
		data.FilesPath = filepath.Join(dir, projects.FilesSubdir)
	}
	agents, err := readInstruction(ctx, inst, key)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	key.Kind = instructions.KindShortTerm
	memory, err := readInstruction(ctx, inst, key)
	if err != nil {
		return nil, err
	}
	data.Instructions, data.Memory = orEmpty(agents), orEmpty(memory)
	return data, nil
}

func platformContext(ctx context.Context, root, cwd, workspace, memoryRoot, skillsPrompt string, connections []connections.AgentConnection, agentNames []string, browserEnabled bool, surface visualize.Surface, now time.Time, inst instructions.Store, cloud *CloudScope) (prompt.Sections, error) {
	isBot := promptRole(ctx) == prompt.Bot
	if inst == nil {
		if cloud != nil {
			return nil, fmt.Errorf("cloud prompt mode requires an instructions store")
		}
		inst = instructions.NewLocalFSStore(root)
	}
	loaded, err := loadPromptInstructions(ctx, inst, cloud, isBot)
	if err != nil {
		return nil, err
	}
	project, err := projectData(ctx, root, inst, cloud)
	if err != nil {
		return nil, err
	}
	var memory *jazplatform.MemoryData
	if cloud != nil {
		memory, err = cloudMemoryData(ctx, inst, cloud)
	} else {
		memory, err = memoryData(memoryRoot, now)
	}
	if err != nil {
		return nil, err
	}
	surface = visualize.NormalizeSurface(string(surface))
	canvasDir := ""
	if surface == visualize.SurfaceCanvas {
		sessionID := mcpsession.ID(ctx)
		if sessionID == "" {
			return nil, fmt.Errorf("canvas prompt needs the session id")
		}
		canvasDir = canvas.Dir(runtimefiles.New(root).Canvases, sessionID)
	}
	data := jazplatform.Data{
		Agents:         orEmpty(loaded.agents),
		AgentNames:     acp.SelectableAgentNames(agentNames),
		Cloud:          loaded.cloud,
		Project:        project,
		Date:           now.Format("January 2, 2006"),
		Time:           now.Format("15:04:05 MST"),
		Timezone:       now.Format("MST (UTCZ07:00)"),
		Weekday:        now.Format("Monday"),
		Human:          now.Format("Monday, January 2, 2006 at 15:04:05 MST"),
		Cwd:            strings.TrimSpace(cwd),
		Device:         sessioncontext.ClientPlatform(ctx),
		BrowserEnabled: browserEnabled,
		CanvasDir:      canvasDir,
		Memory:         memory,
		Connections:    connections,
		Skills:         strings.TrimSpace(skillsPrompt),
	}
	if cloud == nil {
		data.RuntimePaths = runtimePaths(root, workspace)
	}
	if isBot {
		data.BotInstructions = orEmpty(loaded.bots)
	}
	return jazplatform.RenderContext(data)
}

func promptRole(ctx context.Context) prompt.Role {
	switch sessioncontext.SourceType(ctx) {
	case storage.SourceBot, storage.SourceBotMember:
		return prompt.Bot
	default:
		return prompt.Thread
	}
}

func readInstruction(ctx context.Context, store instructions.Store, key instructions.Key) (string, error) {
	doc, err := store.Get(ctx, key)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(doc.Content), nil
}

func runtimePaths(root, workspace string) jazplatform.RuntimePaths {
	root = displayRoot(root)
	defaultWorkspacePath := strings.TrimSpace(workspace)
	if defaultWorkspacePath == "" {
		defaultWorkspacePath = defaultWorkspace(root)
	}
	return jazplatform.RuntimePaths{
		Root:             root,
		SkillsPath:       filepath.Join(root, "skills"),
		SessionsPath:     filepath.Join(root, "sessions"),
		DefaultWorkspace: defaultWorkspacePath,
		WorktreesPath:    filepath.Join(defaultWorkspacePath, ".worktrees"),
	}
}

func displayRoot(root string) string {
	root = strings.TrimSpace(root)
	if root == "" {
		return "~/.jaz"
	}
	return root
}
