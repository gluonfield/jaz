package acp

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"

	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz-harness/provider"
	"github.com/gluonfield/jaz-harness/provider/factory"
	harnessSkills "github.com/gluonfield/jaz-harness/skills"
	"github.com/gluonfield/jaz/backend/internal/localagent"
	"github.com/gluonfield/jaz/backend/internal/skills"
)

func (m *Manager) openJaz(ctx context.Context, cfg AgentConfig, cwd, systemPrompt string) jsonrpc.MessageConn {
	return localagent.Open(ctx, localagent.Config{
		StateDir: filepath.Join(m.cfg.Root, "acp", "jaz"), Workspace: cwd, SystemPrompt: systemPrompt,
		Model: cfg.Model, Effort: cfg.ReasoningEffort,
		Provider: m.jazProvider,
		Skills: func() (*harnessSkills.Catalog, error) {
			load := m.cfg.SkillsForWorkspace
			if load == nil {
				load = func(cwd string) (skills.Catalog, error) { return skills.LoadForWorkspace(m.cfg.Root, cwd) }
			}
			catalog, err := load(cwd)
			if err != nil {
				return nil, err
			}
			return catalog.Harness()
		},
	})
}

func (m *Manager) jazProvider(ctx context.Context, id string) (provider.Provider, error) {
	for _, route := range jazRoutes {
		native, models, err := m.jazSource(route)
		if err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(models, func(model AgentModel) bool { return model.Value == id }) {
			continue
		}
		profile, err := m.jazProfile(ctx, route, native)
		if err != nil {
			return nil, err
		}
		return factory.New(profile)
	}
	return nil, fmt.Errorf("model %q is unavailable for Jaz", id)
}
