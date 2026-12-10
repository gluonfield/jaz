package acpadapter

import (
	"context"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"

	"github.com/gluonfield/jaz/backend/internal/acp"
)

const (
	StateMissing     = "missing"
	StateDownloading = "downloading"
	StateReady       = "ready"
	StateFailed      = "failed"
	StateUnsupported = "unsupported"
)

type InstallStage string

const (
	StageQueued      InstallStage = "queued"
	StageDownloading InstallStage = "downloading"
	StageVerifying   InstallStage = "verifying"
	StageInstalling  InstallStage = "installing"
)

type Status struct {
	Adapter         string
	Version         string
	Platform        string
	Path            string
	BinDirs         string
	State           string
	Stage           InstallStage
	Message         string
	BytesDownloaded int64
	BytesTotal      int64
	ProgressPercent int
}

type Manager struct {
	root       string
	manifest   manifest
	transport  *http.Transport
	installing chan struct{}
	mu         sync.Mutex
	status     map[string]Status
}

func New(root string) *Manager {
	return &Manager{
		root:       root,
		manifest:   parsePinnedManifest(),
		transport:  http.DefaultTransport.(*http.Transport).Clone(),
		installing: make(chan struct{}, 1),
		status:     map[string]Status{},
	}
}

func (m *Manager) ResolveAdapter(ctx context.Context, name string) (acp.AdapterLaunch, error) {
	name = strings.TrimSpace(name)
	spec, err := m.resolveSpec(name)
	if err != nil {
		m.setResolveErrorStatus(name, err)
		return acp.AdapterLaunch{}, err
	}
	if m.installed(spec) {
		m.setStatus(name, readyStatus(spec))
		return spec.launch(), nil
	}
	select {
	case <-ctx.Done():
		return acp.AdapterLaunch{}, ctx.Err()
	case m.installing <- struct{}{}:
	}
	defer func() {
		<-m.installing
	}()
	if m.installed(spec) {
		m.setStatus(name, readyStatus(spec))
		return spec.launch(), nil
	}
	if err := ctx.Err(); err != nil {
		return acp.AdapterLaunch{}, err
	}
	m.setStatus(name, activeStatus(spec, StageDownloading))
	if err := m.installArchive(ctx, spec); err != nil {
		m.setStatus(name, failedStatus(spec, err))
		return acp.AdapterLaunch{}, err
	}
	m.setStatus(name, readyStatus(spec))
	return spec.launch(), nil
}

func (m *Manager) Status(name string) Status {
	name = strings.TrimSpace(name)
	platform, err := platformKey(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		return Status{Adapter: name, State: StateUnsupported, Message: err.Error()}
	}
	if status, ok := m.storedStatus(name); ok {
		return status
	}
	if spec, err := m.resolveSpec(name); err == nil {
		status := readyStatus(spec)
		if !m.installed(spec) {
			status.State = StateMissing
		}
		return status
	}
	return Status{
		Adapter:  name,
		Platform: platform,
		State:    StateMissing,
	}
}

func (m *Manager) Prepare(ctx context.Context, name string) error {
	_, err := m.ResolveAdapter(ctx, name)
	return err
}

func (m *Manager) installed(spec adapterSpec) bool {
	for _, path := range spec.executables() {
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() || (!strings.HasPrefix(spec.Platform, "win32-") && info.Mode().Perm()&0o111 == 0) {
			return false
		}
	}
	return true
}

func (m *Manager) storedStatus(adapter string) (Status, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	status, ok := m.status[adapter]
	return status, ok
}

func (m *Manager) setStatus(adapter string, status Status) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.status[adapter] = status
}

func (m *Manager) advanceDownload(adapter string, received, total int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	status := m.status[adapter]
	status.BytesDownloaded += received
	status.BytesTotal = total
	status.ProgressPercent = progressPercent(status.BytesDownloaded, total)
	m.status[adapter] = status
}

func (m *Manager) setInstallStage(adapter string, stage InstallStage) {
	m.mu.Lock()
	defer m.mu.Unlock()
	status := m.status[adapter]
	status.Stage = stage
	m.status[adapter] = status
}

func (m *Manager) setResolveErrorStatus(adapter string, err error) {
	platform, platformErr := platformKey(runtime.GOOS, runtime.GOARCH)
	state := StateFailed
	if platformErr != nil {
		state = StateUnsupported
	}
	m.setStatus(adapter, Status{
		Adapter:  adapter,
		Platform: platform,
		State:    state,
		Message:  err.Error(),
	})
}

func activeStatus(spec adapterSpec, stage InstallStage) Status {
	return Status{
		Adapter:  spec.Adapter,
		Version:  spec.Version,
		Platform: spec.Platform,
		Path:     spec.Command,
		State:    StateDownloading,
		Stage:    stage,
	}
}

func readyStatus(spec adapterSpec) Status {
	return Status{
		Adapter:  spec.Adapter,
		Version:  spec.Version,
		Platform: spec.Platform,
		Path:     spec.Command,
		BinDirs:  spec.binDirs(),
		State:    StateReady,
	}
}

func failedStatus(spec adapterSpec, err error) Status {
	return Status{
		Adapter:  spec.Adapter,
		Version:  spec.Version,
		Platform: spec.Platform,
		Path:     spec.Command,
		State:    StateFailed,
		Message:  err.Error(),
	}
}

func progressPercent(downloaded, total int64) int {
	if downloaded <= 0 || total <= 0 {
		return 0
	}
	percent := int(downloaded * 100 / total)
	if percent > 100 {
		return 100
	}
	return percent
}
