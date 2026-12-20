package acp

import (
	"context"
	"errors"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/processenv"
)

func antigravityExecutable(dirs string) (string, error) {
	for _, name := range []string{"antigravity", "agy"} {
		if path, err := executableInPath(name, dirs); err == nil {
			return path, nil
		}
	}
	if path, err := ResolveExecutable("antigravity"); err == nil {
		return path, nil
	}
	return ResolveExecutable("agy")
}

const (
	antigravityProbeTTL     = 30 * time.Second
	antigravityProbeTimeout = 25 * time.Second
)

var (
	errAntigravitySignedOut        = errors.New("Sign in with Antigravity")
	errAntigravityProbeUnavailable = errors.New("Could not verify the Antigravity connection. Try again shortly.")
	antigravityProbes              = struct {
		sync.Mutex
		entries map[string]*antigravityProbeEntry
	}{entries: make(map[string]*antigravityProbeEntry)}
)

type antigravityProbeEntry struct {
	catalog   AgentModelCatalog
	checkedAt time.Time
	pending   *antigravityProbe
}

type antigravityProbe struct {
	done   chan struct{}
	result antigravityProbeResult
}

type antigravityProbeResult struct {
	catalog   AgentModelCatalog
	connected bool
	err       error
}

func InvalidateAntigravityAuthCache() {
	antigravityProbes.Lock()
	clear(antigravityProbes.entries)
	antigravityProbes.Unlock()
}

func resolveAntigravityAuth(auth AgentAuthConfig, env map[string]string) resolvedAgentAuth {
	status := antigravityAuthStatus(auth, false)
	if auth.Mode != AuthModeAuto && auth.Mode != AuthModeExistingCLI {
		return status
	}
	path, err := antigravityExecutable(env["PATH"])
	if err != nil {
		return status
	}
	probe := probeAntigravityModels(context.Background(), path, env)
	if probe.connected {
		return antigravityAuthStatus(auth, true)
	}
	status.Reason = probe.err.Error()
	return status
}

func antigravityModels(ctx context.Context, env map[string]string) (AgentModelCatalog, error) {
	path, err := antigravityExecutable(env["PATH"])
	if err != nil {
		return AgentModelCatalog{}, err
	}
	result := probeAntigravityModels(ctx, path, env)
	if result.err != nil {
		return AgentModelCatalog{}, result.err
	}
	return cloneAgentModelCatalog(result.catalog), nil
}

// nativeModels are the models an agent lists for its own account, nil for one
// Jaz's catalogue describes.
func (m *Manager) nativeModels(ctx context.Context, agent string, cfg AgentConfig) ([]AgentModel, error) {
	if agent != AgentAntigravity || cfg.cloudCredentialProfileID != "" {
		return nil, nil
	}
	catalog, err := antigravityModels(ctx, m.probeEnv(agent, cfg))
	return catalog.Models, err
}

func antigravityProbeKey(path string, env map[string]string) string {
	return path + "\x00" + env["HOME"]
}

func probeAntigravityModels(ctx context.Context, path string, env map[string]string) antigravityProbeResult {
	if err := ctx.Err(); err != nil {
		return antigravityProbeResult{err: err}
	}
	key := antigravityProbeKey(path, env)
	antigravityProbes.Lock()
	entry := antigravityProbes.entries[key]
	if entry == nil {
		entry = &antigravityProbeEntry{}
		antigravityProbes.entries[key] = entry
	}
	if time.Since(entry.checkedAt) < antigravityProbeTTL {
		result := antigravityProbeResult{catalog: entry.catalog, connected: true}
		antigravityProbes.Unlock()
		return result
	}
	pending := entry.pending
	if pending == nil {
		pending = &antigravityProbe{done: make(chan struct{})}
		entry.pending = pending
		go finishAntigravityProbe(key, path, env, entry, pending)
	}
	antigravityProbes.Unlock()

	select {
	case <-ctx.Done():
		return antigravityProbeResult{err: ctx.Err()}
	case <-pending.done:
		return pending.result
	}
}

func finishAntigravityProbe(key, path string, env map[string]string, entry *antigravityProbeEntry, pending *antigravityProbe) {
	// agy's keyring attempt can take ten seconds before it retries.
	ctx, cancel := context.WithTimeout(context.Background(), antigravityProbeTimeout)
	defer cancel()
	catalog, err := runAntigravityModels(ctx, path, env)

	antigravityProbes.Lock()
	defer antigravityProbes.Unlock()
	defer close(pending.done)
	if antigravityProbes.entries[key] != entry {
		pending.result.err = errAntigravityProbeUnavailable
		return
	}
	entry.pending = nil
	switch {
	case err == nil:
		entry.catalog, entry.checkedAt = catalog, time.Now()
	case errors.Is(err, errAntigravitySignedOut) || entry.checkedAt.IsZero():
		delete(antigravityProbes.entries, key)
		pending.result = antigravityProbeResult{err: err}
		return
	}
	pending.result = antigravityProbeResult{catalog: catalog, connected: true, err: err}
}

func runAntigravityModels(ctx context.Context, path string, env map[string]string) (AgentModelCatalog, error) {
	cmd := exec.CommandContext(ctx, path, "models")
	cmd.Env = processenv.List(env)
	cmd.WaitDelay = antigravityAccountGrace
	out, err := cmd.Output()
	if err == nil {
		return antigravityCatalog(string(out)), nil
	}
	if exit, ok := errors.AsType[*exec.ExitError](err); ok && ctx.Err() == nil {
		for line := range strings.Lines(string(exit.Stderr)) {
			if strings.TrimSpace(line) == "Error: Please sign in to view available models. Launch the CLI without arguments to sign in." {
				return AgentModelCatalog{}, errAntigravitySignedOut
			}
		}
	}
	return AgentModelCatalog{}, errAntigravityProbeUnavailable
}

func cloneAgentModelCatalog(catalog AgentModelCatalog) AgentModelCatalog {
	out := AgentModelCatalog{
		DefaultModel: catalog.DefaultModel,
		Models:       make([]AgentModel, len(catalog.Models)),
	}
	for i, model := range catalog.Models {
		model.Aliases = append([]string(nil), model.Aliases...)
		model.InputModalities = append([]string(nil), model.InputModalities...)
		model.Reasoning.Efforts = append([]string(nil), model.Reasoning.Efforts...)
		if model.Pricing != nil {
			pricing := *model.Pricing
			model.Pricing = &pricing
		}
		out.Models[i] = model
	}
	return out
}

// antigravityThoughtLevels are the levels agy accepts, lowest first.
var antigravityThoughtLevels = []string{"low", "medium", "high", "xhigh", "max"}

// antigravityCatalog reads agy's "id<TAB>label" listing. agy lists a model once
// for each thought level it offers, and its session options take the model and
// the level separately, so those entries become one model with its levels as
// efforts and their ids as aliases.
func antigravityCatalog(listing string) AgentModelCatalog {
	catalog := AgentModelCatalog{Models: []AgentModel{}}
	listed := map[string]int{}
	for _, line := range strings.Split(listing, "\n") {
		id, label, _ := strings.Cut(strings.TrimSpace(line), "\t")
		id, label = strings.TrimSpace(id), strings.TrimSpace(label)
		if id == "" {
			continue
		}
		if label == "" {
			label = id
		}
		model, name, level := cutAntigravityThoughtLevel(id, label)
		i, seen := listed[model]
		if !seen {
			i = len(catalog.Models)
			listed[model] = i
			catalog.Models = append(catalog.Models, AgentModel{
				Value: model, Label: name,
				Reasoning: ReasoningCapabilities{Status: modelcatalog.ReasoningUnavailable, Scope: ReasoningScopeAgent},
			})
		}
		if level == "" {
			continue
		}
		reasoning := &catalog.Models[i].Reasoning
		reasoning.Status = modelcatalog.ReasoningReady
		reasoning.Efforts = append(reasoning.Efforts, level)
		catalog.Models[i].Aliases = append(catalog.Models[i].Aliases, id)
	}
	for i := range catalog.Models {
		slices.SortFunc(catalog.Models[i].Reasoning.Efforts, func(a, b string) int {
			return slices.Index(antigravityThoughtLevels, a) - slices.Index(antigravityThoughtLevels, b)
		})
	}
	return catalog
}

// antigravityThoughtLevel is the level an id such as "gemini-4-neon-xhigh" ends in.
func antigravityThoughtLevel(id string) string {
	if dash := strings.LastIndexByte(id, '-'); dash > 0 && slices.Contains(antigravityThoughtLevels, id[dash+1:]) {
		return id[dash+1:]
	}
	return ""
}

// cutAntigravityThoughtLevel splits an entry such as "gemini-4-neon-xhigh",
// labelled "Gemini Neon (Extra High)", into its model, the model's name and the
// level. Only the id spells the level as agy takes it; the label's wording
// changes between releases, and one without brackets names a whole model.
func cutAntigravityThoughtLevel(id, label string) (model, name, level string) {
	level = antigravityThoughtLevel(id)
	open := strings.LastIndex(label, " (")
	if level == "" || open < 0 || !strings.HasSuffix(label, ")") {
		return id, label, ""
	}
	return strings.TrimSuffix(id, "-"+level), label[:open], level
}
