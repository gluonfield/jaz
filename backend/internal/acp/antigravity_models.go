package acp

import (
	"context"
	"errors"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/wins/jaz/backend/internal/modelcatalog"
	"github.com/wins/jaz/backend/internal/processenv"
	"golang.org/x/sync/singleflight"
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
		cache *antigravityProbeCache
	}{cache: &antigravityProbeCache{catalogs: make(map[string]antigravityCatalogEntry)}}
)

type antigravityProbeCache struct {
	flight   singleflight.Group
	catalogs map[string]antigravityCatalogEntry
}

type antigravityCatalogEntry struct {
	catalog   AgentModelCatalog
	checkedAt time.Time
}

func InvalidateAntigravityAuthCache() {
	antigravityProbes.Lock()
	antigravityProbes.cache = &antigravityProbeCache{catalogs: make(map[string]antigravityCatalogEntry)}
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
	_, err = probeAntigravityModels(context.Background(), path, env)
	if err == nil {
		return antigravityAuthStatus(auth, true)
	}
	status.Reason = err.Error()
	if errors.Is(err, errAntigravityProbeUnavailable) {
		antigravityProbes.Lock()
		_, wasConnected := antigravityProbes.cache.catalogs[antigravityProbeKey(path, env)]
		antigravityProbes.Unlock()
		if wasConnected {
			return antigravityAuthStatus(auth, true)
		}
	}
	return status
}

func antigravityModels(ctx context.Context, env map[string]string) (AgentModelCatalog, error) {
	path, err := antigravityExecutable(env["PATH"])
	if err != nil {
		return AgentModelCatalog{}, err
	}
	return probeAntigravityModels(ctx, path, env)
}

func antigravityProbeKey(path string, env map[string]string) string {
	return path + "\x00" + env["HOME"]
}

func probeAntigravityModels(ctx context.Context, path string, env map[string]string) (AgentModelCatalog, error) {
	if err := ctx.Err(); err != nil {
		return AgentModelCatalog{}, err
	}
	key := antigravityProbeKey(path, env)
	antigravityProbes.Lock()
	cache := antigravityProbes.cache
	antigravityProbes.Unlock()

	flight := cache.flight.DoChan(key, func() (any, error) {
		antigravityProbes.Lock()
		cached := cache.catalogs[key]
		antigravityProbes.Unlock()
		if time.Since(cached.checkedAt) < antigravityProbeTTL {
			return cached.catalog, nil
		}
		// agy's own keyring attempt can take ten seconds before it retries.
		probeCtx, cancel := context.WithTimeout(context.Background(), antigravityProbeTimeout)
		defer cancel()
		catalog, err := runAntigravityModels(probeCtx, path, env)
		antigravityProbes.Lock()
		defer antigravityProbes.Unlock()
		if cache != antigravityProbes.cache {
			return nil, errAntigravityProbeUnavailable
		}
		switch {
		case err == nil:
			cache.catalogs[key] = antigravityCatalogEntry{catalog: catalog, checkedAt: time.Now()}
		case errors.Is(err, errAntigravitySignedOut):
			delete(cache.catalogs, key)
		}
		return catalog, err
	})
	select {
	case <-ctx.Done():
		return AgentModelCatalog{}, ctx.Err()
	case result := <-flight:
		if result.Err != nil {
			return AgentModelCatalog{}, result.Err
		}
		return cloneAgentModelCatalog(result.Val.(AgentModelCatalog)), nil
	}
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

// cutAntigravityThoughtLevel splits an entry such as "gemini-4-neon-xhigh",
// labelled "Gemini 4 Neon (XHigh)", into its model, the model's name and the
// level. An entry whose id and label do not name the same level is a model
// without one.
func cutAntigravityThoughtLevel(id, label string) (model, name, level string) {
	open := strings.LastIndex(label, " (")
	if open < 0 || !strings.HasSuffix(label, ")") {
		return id, label, ""
	}
	level = strings.ToLower(label[open+2 : len(label)-1])
	model, ok := strings.CutSuffix(id, "-"+level)
	if !ok || model == "" || !slices.Contains(antigravityThoughtLevels, level) {
		return id, label, ""
	}
	return model, label[:open], level
}
