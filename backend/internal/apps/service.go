package apps

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/wins/jaz/backend/internal/appbundle"
	"github.com/wins/jaz/backend/internal/provider"
	"github.com/wins/jaz/backend/internal/storage"
)

const (
	appIDLength      = 26
	appIDAlphabet    = "abcdefghijklmnopqrstuvwxyz0123456789"
	appDraftTTL      = time.Hour
	loopAppEntry     = "index.html"
	MaxKVValueBytes  = 2 << 20
	MaxAIPromptRunes = 64000
	MaxAISystemRunes = 16000
)

var (
	validAppIDRe = regexp.MustCompile(`^[a-z0-9]{26}$`)
	sha256HexRe  = regexp.MustCompile(`^[0-9a-f]{64}$`)

	ErrSharedKVDisabled = errors.New("shared app storage requires a Jaz Cloud workspace")
	ErrCapabilityDenied = errors.New("app does not declare required capability")
	ErrToolNotAllowed   = errors.New("tool is not in app's explicit allowed_tools list")
	ErrAIUnavailable    = errors.New("no local model provider configured for AI completions")
)

type ToolBridge interface {
	CallAppBridgeTool(ctx context.Context, name string, arguments json.RawMessage) (*mcpsdk.CallToolResult, error)
}

type SessionCreator interface {
	LoadSession(ref string) (storage.Session, error)
	CreateSession(input storage.CreateSession) (storage.Session, error)
}

type Service struct {
	store      storage.AppStore
	sessions   SessionCreator
	provider   provider.Provider
	toolBridge ToolBridge
	appsRoot   string
	workspace  string

	publishMu sync.Mutex

	keyOnce sync.Once
	key     []byte
	keyErr  error
}

func NewService(
	store storage.AppStore,
	sessions SessionCreator,
	modelProvider provider.Provider,
	toolBridge ToolBridge,
	rootDir string,
	workspaceDir string,
) *Service {
	return &Service{
		store:      store,
		sessions:   sessions,
		provider:   modelProvider,
		toolBridge: toolBridge,
		appsRoot:   filepath.Join(rootDir, "apps"),
		workspace:  workspaceDir,
	}
}

func IsValidAppID(id string) bool {
	return validAppIDRe.MatchString(id)
}

func IsValidSHA256(s string) bool {
	return sha256HexRe.MatchString(s)
}

func NormalizeVisibility(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", storage.AppVisibilityPrivate:
		return storage.AppVisibilityPrivate, nil
	case storage.AppVisibilitySelected:
		return storage.AppVisibilitySelected, nil
	case storage.AppVisibilitySpace:
		return storage.AppVisibilitySpace, nil
	case storage.AppVisibilityTeam:
		return storage.AppVisibilityTeam, nil
	default:
		return "", errors.New("visibility must be private, selected, space, or team (public links are disabled)")
	}
}

func generateAppID() (string, error) {
	out := make([]byte, appIDLength)
	max := big.NewInt(int64(len(appIDAlphabet)))
	for i := range out {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		out[i] = appIDAlphabet[n.Int64()]
	}
	return string(out), nil
}

func (s *Service) signingKey() ([]byte, error) {
	s.keyOnce.Do(func() {
		s.key, s.keyErr = loadOrCreateTicketKey(s.appsRoot)
	})
	return s.key, s.keyErr
}

func writeBundleDir(dir string, files []appbundle.FileEntry) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	for _, f := range files {
		cleanPath, err := appbundle.ValidatePath(f.Path)
		if err != nil {
			return err
		}
		fullPath := filepath.Join(dir, filepath.FromSlash(cleanPath))
		if err := os.MkdirAll(filepath.Dir(fullPath), 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(fullPath, f.Data, 0o600); err != nil {
			return err
		}
	}
	return nil
}

func copyBundleFiles(srcDir, dstDir string, files []storage.AppBundleFile) error {
	if err := os.MkdirAll(dstDir, 0o700); err != nil {
		return err
	}
	for _, f := range files {
		cleanPath, err := appbundle.ValidatePath(f.Path)
		if err != nil {
			return err
		}
		data, err := os.ReadFile(filepath.Join(srcDir, filepath.FromSlash(cleanPath)))
		if err != nil {
			return fmt.Errorf("read staged file %s: %w", cleanPath, err)
		}
		dstPath := filepath.Join(dstDir, filepath.FromSlash(cleanPath))
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(dstPath, data, 0o600); err != nil {
			return fmt.Errorf("write app file %s: %w", cleanPath, err)
		}
	}
	return nil
}

func (s *Service) StageDraft(ctx context.Context, bundle appbundle.Bundle, targetAppID, sourceThreadID string) (storage.AppDraft, error) {
	targetAppID = strings.TrimSpace(targetAppID)
	if targetAppID != "" {
		if !IsValidAppID(targetAppID) {
			return storage.AppDraft{}, errors.New("invalid target_app_id")
		}
		if _, err := s.store.GetApp(ctx, targetAppID); err != nil {
			return storage.AppDraft{}, err
		}
	}
	draftID := "adraft_" + uuid.NewString()
	draftDir := filepath.Join(s.appsRoot, "drafts", draftID)
	if err := writeBundleDir(draftDir, bundle.Files); err != nil {
		_ = os.RemoveAll(draftDir)
		return storage.AppDraft{}, err
	}

	filesMeta := make([]storage.AppBundleFile, 0, len(bundle.Files))
	for _, f := range bundle.Files {
		filesMeta = append(filesMeta, storage.AppBundleFile{
			Path:        f.Path,
			SizeBytes:   f.SizeBytes,
			SHA256:      f.SHA256,
			ContentType: f.ContentType,
		})
	}
	extURLs := make([]storage.AppExternalURL, 0, len(bundle.ExternalURLs))
	for _, u := range bundle.ExternalURLs {
		extURLs = append(extURLs, storage.AppExternalURL{
			URL:         u.URL,
			Host:        u.Host,
			Allowlisted: u.Allowlisted,
			SourceFile:  u.SourceFile,
		})
	}
	var iconJSON json.RawMessage
	if bundle.Manifest.Icon != nil {
		iconJSON, _ = json.Marshal(bundle.Manifest.Icon)
	}

	draft, err := s.store.CreateAppDraft(ctx, storage.AppDraft{
		ID:             draftID,
		WorkspaceID:    storage.LocalWorkspaceID,
		TargetAppID:    targetAppID,
		SourceThreadID: strings.TrimSpace(sourceThreadID),
		Title:          bundle.Manifest.Title,
		Description:    bundle.Manifest.Description,
		IconJSON:       iconJSON,
		Kind:           bundle.Manifest.Kind,
		BundleSHA256:   bundle.BundleSHA256,
		EntryPath:      bundle.Manifest.Entry,
		StorageDir:     draftDir,
		SizeBytes:      bundle.SizeBytes,
		FileCount:      bundle.FileCount,
		ManifestJSON:   bundle.ManifestJSON,
		Capabilities:   bundle.Manifest.Capabilities,
		AllowedTools:   bundle.Manifest.AllowedTools,
		ExternalURLs:   extURLs,
		Warnings:       bundle.Warnings,
		Files:          filesMeta,
		ExpiresAt:      time.Now().UTC().Add(appDraftTTL),
	})
	if err != nil {
		_ = os.RemoveAll(draftDir)
		return storage.AppDraft{}, err
	}
	return draft, nil
}

// PublishBundle saves a bundle at once as a private app, or as the next version
// of targetAppID. A bundle with elevated capabilities is staged for approval instead.
//
// A sourceKey lets a thread save again into the same app and skip identical versions.
func (s *Service) PublishBundle(ctx context.Context, bundle appbundle.Bundle, targetAppID, sourceThreadID, sourceKey string) (storage.App, storage.AppVersion, bool, error) {
	if appbundle.RequiresPublishApproval(bundle.Manifest.Capabilities) {
		return storage.App{}, storage.AppVersion{}, false, storage.ErrAppApprovalRequired
	}
	s.publishMu.Lock()
	defer s.publishMu.Unlock()
	if sourceKey != "" {
		var saved storage.App
		var err error
		if targetAppID == "" {
			saved, err = s.store.GetAppBySource(ctx, storage.LocalWorkspaceID, sourceThreadID, sourceKey)
			targetAppID = saved.ID
		} else {
			saved, err = s.store.GetApp(ctx, targetAppID)
		}
		if err != nil && (targetAppID != "" || !errors.Is(err, storage.ErrAppNotFound)) {
			return storage.App{}, storage.AppVersion{}, false, err
		}
		if saved.BundleSHA256 == bundle.BundleSHA256 {
			ver, err := s.store.GetAppVersion(ctx, saved.ID, saved.CurrentVersion)
			return saved, ver, false, err
		}
	}
	draft, err := s.StageDraft(ctx, bundle, targetAppID, sourceThreadID)
	if err != nil {
		return storage.App{}, storage.AppVersion{}, false, err
	}
	return s.publishFromDraft(ctx, PublishInput{
		RequestedID:  draft.TargetAppID,
		DraftID:      draft.ID,
		BundleSHA256: draft.BundleSHA256,
		SourceKey:    sourceKey,
	})
}

// CreateBoard adds a board: an app that holds other apps as tiles.
func (s *Service) CreateBoard(ctx context.Context, title string) (storage.App, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		return storage.App{}, errors.New("board title is required")
	}
	if utf8.RuneCountInString(title) > appbundle.MaxTitleRunes {
		return storage.App{}, errors.New("title exceeds maximum length")
	}
	return s.createApp(ctx, storage.App{Title: title, Kind: storage.AppKindBoard})
}

// EnsureLoopApp returns the app a loop keeps on its boards, adding an
// unpublished one for a loop that has none.
func (s *Service) EnsureLoopApp(ctx context.Context, loopID, title string) (storage.App, error) {
	app, err := s.store.GetAppByLoop(ctx, loopID)
	if !errors.Is(err, storage.ErrAppNotFound) {
		return app, err
	}
	return s.createApp(ctx, storage.App{Title: title, Kind: storage.AppKindArtifact, LoopID: loopID})
}

func (s *Service) createApp(ctx context.Context, app storage.App) (storage.App, error) {
	id, err := generateAppID()
	if err != nil {
		return storage.App{}, err
	}
	app.ID = id
	return s.store.CreateApp(ctx, app)
}

// PublishLoopApp saves html as the next version of the app a loop keeps on its
// boards.
func (s *Service) PublishLoopApp(ctx context.Context, appID, title, html, sourceThreadID string) (storage.App, error) {
	bundle, err := appbundle.PackFiles(appbundle.Manifest{
		Format: appbundle.Format,
		Title:  title,
		Kind:   appbundle.KindArtifact,
		Entry:  loopAppEntry,
	}, map[string][]byte{loopAppEntry: []byte(html)})
	if err != nil {
		return storage.App{}, err
	}
	app, _, _, err := s.PublishBundle(ctx, bundle, appID, sourceThreadID, "")
	return app, err
}

type PublishInput struct {
	RequestedID  string
	DraftID      string
	BundleSHA256 string
	SourceKey    string
	Title        string
	Description  string
	Visibility   string
}

func (s *Service) PublishFromDraft(ctx context.Context, input PublishInput) (storage.App, storage.AppVersion, bool, error) {
	s.publishMu.Lock()
	defer s.publishMu.Unlock()
	return s.publishFromDraft(ctx, input)
}

func (s *Service) publishFromDraft(ctx context.Context, input PublishInput) (storage.App, storage.AppVersion, bool, error) {
	draftID := strings.TrimSpace(input.DraftID)
	sha := strings.ToLower(strings.TrimSpace(input.BundleSHA256))
	if draftID == "" || !IsValidSHA256(sha) {
		return storage.App{}, storage.AppVersion{}, false, errors.New("draft_id and 64-hex bundle_sha256 are required (stage a preflight draft first)")
	}
	if title := strings.TrimSpace(input.Title); title != "" && utf8.RuneCountInString(title) > appbundle.MaxTitleRunes {
		return storage.App{}, storage.AppVersion{}, false, errors.New("title exceeds maximum length")
	}
	if desc := strings.TrimSpace(input.Description); utf8.RuneCountInString(desc) > appbundle.MaxDescRunes {
		return storage.App{}, storage.AppVersion{}, false, errors.New("description exceeds maximum length")
	}

	var vis string
	if strings.TrimSpace(input.Visibility) != "" {
		var err error
		vis, err = NormalizeVisibility(input.Visibility)
		if err != nil {
			return storage.App{}, storage.AppVersion{}, false, err
		}
	}

	draft, err := s.store.GetAppDraft(ctx, draftID)
	if err != nil {
		return storage.App{}, storage.AppVersion{}, false, err
	}
	if draft.ConsumedAt != nil || time.Now().UTC().After(draft.ExpiresAt) {
		return storage.App{}, storage.AppVersion{}, false, storage.ErrAppDraftConsumed
	}
	if draft.BundleSHA256 != sha {
		return storage.App{}, storage.AppVersion{}, false, storage.ErrAppDraftMismatch
	}

	var (
		appID       string
		isNew       bool
		nextVersion int
	)
	requestedID := strings.TrimSpace(input.RequestedID)
	if requestedID == "" || requestedID == "new" {
		if draft.TargetAppID != "" {
			return storage.App{}, storage.AppVersion{}, false, fmt.Errorf("draft is bound to target_app_id %s", draft.TargetAppID)
		}
		appID, err = generateAppID()
		if err != nil {
			return storage.App{}, storage.AppVersion{}, false, err
		}
		isNew = true
		nextVersion = 1
	} else {
		if !IsValidAppID(requestedID) {
			return storage.App{}, storage.AppVersion{}, false, errors.New("app id must be 26 lowercase alphanumeric characters or 'new'")
		}
		if draft.TargetAppID != "" && draft.TargetAppID != requestedID {
			return storage.App{}, storage.AppVersion{}, false, storage.ErrAppForbidden
		}
		exists, nv, err := s.store.ReserveNextAppVersion(ctx, requestedID)
		if err != nil {
			return storage.App{}, storage.AppVersion{}, false, err
		}
		appID = requestedID
		isNew = !exists
		nextVersion = nv
	}

	dstDir := filepath.Join(s.appsRoot, appID, fmt.Sprintf("v%d", nextVersion))
	if err := copyBundleFiles(draft.StorageDir, dstDir, draft.Files); err != nil {
		_ = os.RemoveAll(dstDir)
		return storage.App{}, storage.AppVersion{}, false, err
	}

	app, ver, err := s.store.PublishAppFromDraft(ctx, storage.PublishAppDraftParams{
		AppID:          appID,
		IsNew:          isNew,
		WorkspaceID:    storage.LocalWorkspaceID,
		DraftID:        draft.ID,
		SourceKey:      input.SourceKey,
		ExpectedSHA256: sha,
		Title:          input.Title,
		Description:    input.Description,
		Visibility:     vis,
		Version:        nextVersion,
		StorageDir:     dstDir,
	})
	if err != nil {
		_ = os.RemoveAll(dstDir)
		return storage.App{}, storage.AppVersion{}, false, err
	}
	_ = os.RemoveAll(draft.StorageDir)
	return app, ver, isNew, nil
}

func (s *Service) ListApps(ctx context.Context, filter storage.AppListFilter) ([]storage.App, error) {
	return s.store.ListApps(ctx, storage.LocalWorkspaceID, filter)
}

func (s *Service) GetApp(ctx context.Context, appID string) (storage.App, *storage.AppVersion, error) {
	app, err := s.store.GetApp(ctx, appID)
	if err != nil {
		return storage.App{}, nil, err
	}
	var currentVer *storage.AppVersion
	if app.CurrentVersion > 0 {
		if v, err := s.store.GetAppVersion(ctx, app.ID, app.CurrentVersion); err == nil {
			currentVer = &v
		}
	}
	return app, currentVer, nil
}

func (s *Service) ListVersions(ctx context.Context, appID string) ([]storage.AppVersion, error) {
	if _, err := s.store.GetApp(ctx, appID); err != nil {
		return nil, err
	}
	return s.store.ListAppVersions(ctx, appID)
}

func (s *Service) UpdateApp(ctx context.Context, appID string, patch storage.AppPatch) (storage.App, error) {
	return s.store.UpdateApp(ctx, appID, patch)
}

func (s *Service) Rollback(ctx context.Context, appID string, version int) (storage.App, storage.AppVersion, error) {
	return s.store.RollbackAppVersion(ctx, appID, version)
}

func (s *Service) DeleteApp(ctx context.Context, appID string) error {
	s.publishMu.Lock()
	defer s.publishMu.Unlock()
	dirs, err := s.store.MarkAppDeleting(ctx, appID)
	if err != nil {
		return err
	}
	_ = os.RemoveAll(filepath.Join(s.appsRoot, appID))
	for _, dir := range dirs {
		if dir != "" {
			_ = os.RemoveAll(dir)
		}
	}
	return s.store.FinalizeDeleteApp(ctx, appID)
}

// ThreadCopy is a new thread holding a copy of an app's files to edit.
type ThreadCopy struct {
	Thread        storage.Session `json:"thread"`
	RunID         string          `json:"run_id"`
	SourceAppID   string          `json:"source_app_id"`
	SourceVersion int             `json:"source_version"`
	BundleSHA256  string          `json:"bundle_sha256"`
	HydratedFiles []string        `json:"hydrated_files"`
}

func (s *Service) CopyToThread(ctx context.Context, appID, title string) (ThreadCopy, error) {
	if s.sessions == nil {
		return ThreadCopy{}, errors.New("sessions store not configured")
	}
	app, err := s.store.GetApp(ctx, appID)
	if err != nil {
		return ThreadCopy{}, err
	}
	if app.CurrentVersion <= 0 {
		return ThreadCopy{}, errors.New("app has nothing saved to copy")
	}
	ver, err := s.store.GetAppVersion(ctx, app.ID, app.CurrentVersion)
	if err != nil {
		return ThreadCopy{}, err
	}

	copyDir := filepath.Join(s.workspace, "app-copies", app.ID+"-"+uuid.NewString())
	if err := copyBundleFiles(ver.StorageDir, copyDir, ver.Files); err != nil {
		_ = os.RemoveAll(copyDir)
		return ThreadCopy{}, err
	}

	threadTitle := strings.TrimSpace(title)
	if threadTitle == "" {
		threadTitle = "Copy of " + app.Title
	}
	session, err := s.sessions.CreateSession(storage.CreateSession{
		Title:       threadTitle,
		Runtime:     storage.RuntimeACP,
		RuntimeRef:  &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: copyDir},
		WorkspaceID: storage.LocalWorkspaceID,
		SourceType:  "app_remix",
		SourceID:    app.ID,
	})
	if err != nil {
		_ = os.RemoveAll(copyDir)
		return ThreadCopy{}, err
	}
	paths := make([]string, 0, len(ver.Files))
	for _, f := range ver.Files {
		paths = append(paths, f.Path)
	}
	return ThreadCopy{
		Thread:        session,
		RunID:         session.ID,
		SourceAppID:   app.ID,
		SourceVersion: ver.Version,
		BundleSHA256:  ver.BundleSHA256,
		HydratedFiles: paths,
	}, nil
}
