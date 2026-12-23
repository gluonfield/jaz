package plugins

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

// Bump when an importer change requires rebuilding catalogs at the same Git SHA.
const sourceImporterVersion = 3

// Older backends can replace a cache without updating its import key.
func catalogImportKey(source storage.PluginSourceRecord) string {
	digest := sha256.New()
	digest.Write(source.CatalogJSON)
	for _, path := range source.Paths {
		digest.Write([]byte{0})
		digest.Write([]byte(path))
	}
	return fmt.Sprintf("%d:%s:%x", sourceImporterVersion, source.CommitSHA, digest.Sum(nil))
}

type SourceView struct {
	ID            string             `json:"id"`
	Repository    string             `json:"repository"`
	URL           string             `json:"url"`
	Ref           string             `json:"ref,omitempty"`
	Paths         []string           `json:"paths,omitempty"`
	CommitSHA     string             `json:"commit_sha,omitempty"`
	AutoUpdate    bool               `json:"auto_update,omitempty"`
	IsMarketplace bool               `json:"is_marketplace,omitempty"`
	BuiltIn       bool               `json:"built_in,omitempty"`
	Plugins       []MarketplaceEntry `json:"plugins,omitempty"`
	CheckedAt     time.Time          `json:"checked_at,omitempty"`
}

func DefaultMarketplaceSourceID() string {
	repoURL, err := repositoryURL(DefaultMarketplaceRepo)
	if err != nil {
		return strings.ToLower(DefaultMarketplaceRepo)
	}
	return sourceIDFor(repoURL, "")
}

func (s *Service) ListSources(ctx context.Context) ([]SourceView, error) {
	if s.state == nil {
		return []SourceView{}, nil
	}
	records, err := s.state.ListPluginSources(ctx, s.activeWorkspaceID())
	if err != nil {
		return nil, err
	}
	out := make([]SourceView, 0, len(records))
	for _, record := range records {
		var entries []MarketplaceEntry
		_ = json.Unmarshal(record.CatalogJSON, &entries)
		out = append(out, sourceViewFromRecord(record, entries))
	}
	return out, nil
}

func (s *Service) AddSource(ctx context.Context, input RepositoryInput) (SourceView, error) {
	if s.store == nil || s.state == nil {
		return SourceView{}, errors.New("plugin store unavailable")
	}
	record, entries, err := s.store.InspectSource(ctx, input)
	if err != nil {
		return SourceView{}, err
	}
	record.WorkspaceID = s.activeWorkspaceID()
	if err := s.state.SavePluginSource(ctx, record); err != nil {
		return SourceView{}, err
	}
	return sourceViewFromRecord(record, entries), nil
}

// EnsureDefaultSource seeds the official Jaz plugin marketplace when it is not
// already registered in the local workspace.
func (s *Service) EnsureDefaultSource(ctx context.Context) (bool, error) {
	if s.store == nil || s.state == nil || !s.isLocalWorkspace() {
		return false, nil
	}
	sources, err := s.state.ListPluginSources(ctx, s.activeWorkspaceID())
	if err != nil {
		return false, err
	}
	officialID := DefaultMarketplaceSourceID()
	for _, src := range sources {
		if src.ID == officialID {
			return false, nil
		}
	}
	if _, err := s.AddSource(ctx, RepositoryInput{
		Repository: DefaultMarketplaceRepo,
		AutoUpdate: true,
	}); err != nil {
		return false, err
	}
	return true, nil
}

// SyncSources ensures the official marketplace is seeded and refreshes all
// configured sources and installed Git plugins without redundantly re-checking
// a freshly seeded official catalog in the same pass.
func (s *Service) SyncSources(ctx context.Context) error {
	added, ensureErr := s.EnsureDefaultSource(ctx)
	skipID := ""
	if added {
		skipID = DefaultMarketplaceSourceID()
	}
	refreshErr := s.refreshSources(ctx, skipID)
	if ensureErr != nil || s.store == nil || s.state == nil || !s.isLocalWorkspace() {
		return errors.Join(ensureErr, refreshErr)
	}
	return errors.Join(refreshErr, s.seedJazSkills(ctx))
}

const defaultSkillsID = "jaz-skills"

func (s *Store) skillsMarker() string { return filepath.Join(s.dir, ".jaz-skills-seeded") }

func (s *Store) markSkillsSeeded() error {
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return err
	}
	return os.WriteFile(s.skillsMarker(), nil, 0o600)
}

// A successful seed outlives removal. A failed fetch retries on the next sync.
func (s *Service) seedJazSkills(ctx context.Context) error {
	const id = defaultSkillsID
	if _, err := os.Stat(s.store.skillsMarker()); !os.IsNotExist(err) {
		return err
	}
	sourceID := DefaultMarketplaceSourceID()
	src, ok, err := s.state.GetPluginSource(ctx, storage.LocalWorkspaceID, sourceID)
	if err != nil || !ok {
		return err
	}
	var entries []MarketplaceEntry
	if err := json.Unmarshal(src.CatalogJSON, &entries); err != nil {
		return err
	}
	if !slices.ContainsFunc(entries, func(entry MarketplaceEntry) bool { return entry.ID == id }) {
		return nil
	}
	if done, err := s.store.commitSkillsSeed(ctx, nil); done || err != nil {
		return err
	}
	input := RepositoryInput{Repository: DefaultMarketplaceRepo, SourceID: sourceID, PluginID: id, Paths: []string{"plugins/jaz-skills"}}
	_, err = s.store.fetchRepository(ctx, input, func(ctx context.Context, fetched []preparedPlugin) ([]Plugin, error) {
		_, err := s.store.commitSkillsSeed(ctx, fetched)
		return nil, err
	})
	return err
}

// A nil candidate is a preflight. Recheck after fetching under the same lock as Remove.
func (s *Store) commitSkillsSeed(ctx context.Context, fetched []preparedPlugin) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	const id = defaultSkillsID
	if s.ActiveWorkspaceID() != storage.LocalWorkspaceID {
		return false, ErrConflict
	}
	if _, err := os.Stat(s.skillsMarker()); !os.IsNotExist(err) {
		return true, err
	}
	_, installed, err := s.stateStore.GetPluginState(ctx, storage.LocalWorkspaceID, id)
	if err != nil {
		return false, err
	}
	if _, err := os.Lstat(filepath.Join(s.dir, id)); err == nil {
		installed = true
	} else if !os.IsNotExist(err) {
		return false, err
	}
	if !installed {
		if fetched == nil {
			return false, nil
		}
		if len(fetched) != 1 {
			return false, ErrInvalid
		}
		p := fetched[0].plugin
		if p.ID != id || len(p.Skills) == 0 || len(p.MCPServers) != 0 || len(p.Tools) != 0 || p.Page != nil {
			return false, ErrInvalid
		}
		if _, err := s.publishLocked(ctx, storage.LocalWorkspaceID, fetched); err != nil {
			return false, err
		}
	}
	return true, s.markSkillsSeeded()
}

func (s *Service) RemoveSource(ctx context.Context, id string) error {
	if s.state == nil {
		return ErrNotFound
	}
	id = strings.TrimSpace(id)
	if id == DefaultMarketplaceSourceID() {
		return fmt.Errorf("%w: the official Jaz marketplace cannot be disconnected", ErrInvalid)
	}
	deleted, err := s.state.DeletePluginSource(ctx, s.activeWorkspaceID(), id)
	if err != nil {
		return err
	}
	if !deleted {
		return ErrNotFound
	}
	return nil
}

// RefreshSources checks configured marketplaces and installed Git plugins via
// deduplicated parallel git ls-remote calls, updating cached catalogs and
// auto-updating sources marked auto_update=true.
func (s *Service) RefreshSources(ctx context.Context) error {
	return s.refreshSources(ctx, "")
}

func (s *Service) refreshSources(ctx context.Context, skipSourceID string) error {
	if s.store == nil || s.state == nil {
		return nil
	}
	ws := s.activeWorkspaceID()
	sources, err := s.state.ListPluginSources(ctx, ws)
	if err != nil {
		return err
	}
	states, err := s.state.ListPluginStates(ctx, ws)
	if err != nil {
		return err
	}

	targets := map[repoRef]struct{}{}
	for _, src := range sources {
		if src.ID != skipSourceID {
			targets[repoRef{url: src.URL, ref: src.Ref}] = struct{}{}
		}
	}
	results := remoteCommits(ctx, targets)

	var errs []error
	for i, src := range sources {
		if src.ID == skipSourceID {
			continue
		}
		res := results[repoRef{url: src.URL, ref: src.Ref}]
		if res.err != nil {
			errs = append(errs, res.err)
			continue
		}
		if res.sha != src.CommitSHA || src.CatalogImportKey != catalogImportKey(src) {
			updated, _, inspectErr := s.store.InspectSource(ctx, RepositoryInput{
				Repository: src.Repository,
				Ref:        src.Ref,
				Paths:      src.Paths,
				AutoUpdate: src.AutoUpdate,
			})
			if inspectErr != nil {
				errs = append(errs, inspectErr)
				continue
			}
			src = updated
		} else {
			src.CheckedAt = time.Now().UTC()
		}
		src.WorkspaceID = ws
		if err := s.state.SavePluginSource(ctx, src); err != nil {
			errs = append(errs, err)
		}
		sources[i] = src
	}

	marketplaces := make(map[string]storage.PluginSourceRecord, len(sources))
	for _, src := range sources {
		marketplaces[src.ID] = src
	}
	tracked := make(map[string]repoRef, len(states))
	targets = map[repoRef]struct{}{}
	for _, st := range states {
		source := installedSource(st, marketplaces[st.SourceID])
		repoURL, err := repositoryURL(source.Repository)
		if err != nil {
			continue
		}
		target := repoRef{url: repoURL, ref: source.Ref}
		tracked[st.PluginID] = target
		if _, checked := results[target]; !checked {
			targets[target] = struct{}{}
		}
	}
	maps.Copy(results, remoteCommits(ctx, targets))

	for _, st := range states {
		target, ok := tracked[st.PluginID]
		if !ok {
			continue
		}
		res := results[target]
		if res.err != nil {
			continue
		}
		if res.sha != st.CommitSHA && marketplaces[st.SourceID].AutoUpdate {
			if _, updateErr := s.store.Update(ctx, st.PluginID); updateErr != nil {
				errs = append(errs, updateErr)
			}
			continue
		}
		if res.sha != st.RemoteSHA {
			st.WorkspaceID = ws
			st.RemoteSHA = res.sha
			if saveErr := s.state.SavePluginState(ctx, st); saveErr != nil {
				errs = append(errs, saveErr)
			}
		}
	}
	return errors.Join(errs...)
}

type repoRef struct{ url, ref string }

type remoteResult struct {
	sha string
	err error
}

// remoteCommits resolves each target with one parallel git ls-remote.
func remoteCommits(ctx context.Context, targets map[repoRef]struct{}) map[repoRef]remoteResult {
	results := make(map[repoRef]remoteResult, len(targets))
	var mu sync.Mutex
	var wg sync.WaitGroup
	for target := range targets {
		wg.Go(func() {
			sha, err := RemoteCommit(ctx, target.url, target.ref)
			mu.Lock()
			results[target] = remoteResult{sha: sha, err: err}
			mu.Unlock()
		})
	}
	wg.Wait()
	return results
}

// installedSource is where an installed plugin updates from: its marketplace's
// current listing, which may pin another commit or repository, or else where
// it was installed from.
func installedSource(state storage.PluginStateRecord, marketplace storage.PluginSourceRecord) Source {
	var entries []MarketplaceEntry
	_ = json.Unmarshal(marketplace.CatalogJSON, &entries)
	for _, entry := range entries {
		if entry.ID == state.PluginID {
			return entry.installSource(sourceViewFromRecord(marketplace, nil))
		}
	}
	return Source{ID: state.SourceID, Repository: state.SourceRepository, Ref: state.SourceRef, Path: state.SourcePath}
}

func sourceViewFromRecord(record storage.PluginSourceRecord, entries []MarketplaceEntry) SourceView {
	return SourceView{
		ID:            record.ID,
		Repository:    record.Repository,
		URL:           record.URL,
		Ref:           record.Ref,
		Paths:         record.Paths,
		CommitSHA:     record.CommitSHA,
		AutoUpdate:    record.AutoUpdate,
		IsMarketplace: record.IsMarketplace,
		BuiltIn:       record.ID == DefaultMarketplaceSourceID(),
		Plugins:       entries,
		CheckedAt:     record.CheckedAt,
	}
}
