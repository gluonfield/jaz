package acp

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz-harness/provider"
	"github.com/gluonfield/jaz-harness/provider/factory"
	"github.com/gluonfield/jaz-harness/schema"
	harnessSkills "github.com/gluonfield/jaz-harness/skills"
	"github.com/gluonfield/jaz/backend/internal/localagent"
	"github.com/gluonfield/jaz/backend/internal/skills"
	"github.com/google/uuid"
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

func (m *Manager) jazProvider(ctx context.Context, id string) (provider.Provider, int, error) {
	for _, route := range jazRoutes {
		native, models, err := m.jazSource(route)
		if err != nil {
			return nil, 0, err
		}
		i := slices.IndexFunc(models, func(model AgentModel) bool { return model.Value == id })
		if i < 0 {
			continue
		}
		profile, err := m.jazProfile(ctx, route, native)
		if err != nil {
			return nil, 0, err
		}
		p, err := factory.New(profile)
		return p, models[i].ContextLength, err
	}
	return nil, 0, fmt.Errorf("model %q is unavailable for Jaz", id)
}

func (m *Manager) runJazUtilityPrompt(ctx context.Context, model string, req UtilityPromptRequest, record func(usageReport)) (string, error) {
	p, _, err := m.jazProvider(ctx, model)
	if err != nil {
		return "", err
	}
	id := uuid.NewString()
	var streamed strings.Builder
	out, err := p.Stream(ctx, provider.Request{
		ThreadID: id, CacheKey: id, Model: model, ReasoningEffort: req.ReasoningEffort,
		SystemPrompt: req.Instructions, MaxOutputTokens: 512,
		Messages: []schema.Message{{
			Role: schema.RoleUser, Blocks: []schema.ContentBlock{{Type: schema.BlockText, Text: req.Message}},
		}},
	}, func(chunk provider.StreamChunk) {
		if chunk.Kind == provider.DeltaText {
			streamed.WriteString(chunk.Text)
		}
	})
	raw, _ := json.Marshal(out.Usage)
	record(usageReportFromRaw(raw))
	if err != nil {
		return "", err
	}
	final := schema.Message{Blocks: out.Blocks}
	return firstNonEmpty(final.TextContent(), streamed.String()), nil
}
