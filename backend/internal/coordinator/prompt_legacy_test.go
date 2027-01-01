package coordinator

import (
	"context"
	"time"

	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	shared "github.com/gluonfield/jaz/protocol/prompt"
)

func previewPrompt(ctx context.Context, root, workspace, memoryRoot, skillsPrompt string, connections []connections.AgentConnection, agentNames []string, browserEnabled bool, surface visualize.Surface, now time.Time, inst instructions.Store, cloud *CloudScope) (string, error) {
	if cloud == nil && workspace == "" {
		workspace = defaultWorkspace(root)
	}
	sections, err := platformContext(ctx, root, workspace, workspace, memoryRoot, skillsPrompt, connections, agentNames, browserEnabled, surface, now, inst, cloud)
	return shared.Prefix(promptRole(ctx), shared.Surface(surface), shared.Direct) + "\n\n" + sections.Text(), err
}

func (b *Builder) SystemPrompt() (string, error) {
	ctx := context.Background()
	base := shared.Prefix(promptRole(ctx), shared.Chat, shared.Direct)
	sections, err := b.TurnContext(ctx, b.workspace, string(visualize.SurfaceChat))
	return base + "\n\n" + sections.Text(), err
}

func (b *Builder) SkillsPrompt() (string, error) {
	sections, err := b.TurnContext(context.Background(), b.workspace, string(visualize.SurfaceChat))
	for _, section := range sections {
		if section.Kind == shared.Skills {
			return section.Text, err
		}
	}
	return "", err
}

func (b *Builder) ACPPrompt(cwd string) (string, error) {
	return b.ACPPromptForArtifactSurface(cwd, string(visualize.SurfaceChat))
}

func (b *Builder) ACPPromptForArtifactSurface(cwd, surface string) (string, error) {
	return b.previewACP(context.Background(), cwd, surface)
}

func (b *Builder) previewACP(ctx context.Context, cwd, surface string) (string, error) {
	base := b.PrefixForContext(ctx, surface, shared.ACP)
	sections, err := b.TurnContext(ctx, cwd, surface)
	return base + "\n\n" + sections.Text(), err
}
