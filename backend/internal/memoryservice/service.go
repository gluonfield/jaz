// Package memoryservice is the single owner of jaz's embedded memory: the
// jazmem instance, the live enabled gate, the maintenance scheduler, and the
// MCP surface. Everything that consumes memory takes this service instead of
// re-deriving its own gate.
package memoryservice

import (
	"context"
	"net/http"
	"sync"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/settings"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jazmem/pkg/jazmem"
	"github.com/gluonfield/jazmem/pkg/jazmemhttp"
)

type SchedulerControl interface {
	Start()
	Stop()
	Running() bool
}

type SearchRequest struct {
	Query    string
	Limit    int
	Deep     bool
	ParentID string
}

type Searcher interface {
	SearchMemory(context.Context, SearchRequest) (string, error)
}

type Service struct {
	*jazmem.Memory

	Scheduler SchedulerControl

	store    storage.SettingsStorage
	mcpURL   string
	searcher Searcher

	mcpOnce sync.Once
	mcp     http.Handler

	apiOnce sync.Once
	api     http.Handler
}

func New(memory *jazmem.Memory, store storage.SettingsStorage, scheduler SchedulerControl, mcpURL string) *Service {
	return &Service{Memory: memory, Scheduler: scheduler, store: store, mcpURL: mcpURL}
}

func (s *Service) SetSearcher(searcher Searcher) {
	s.searcher = searcher
}

// Enabled is the live master switch, read per use so toggling needs no restart.
func (s *Service) Enabled() bool {
	return settings.MemoryEnabled(s.store)
}

func (s *Service) MCPURL() string { return s.mcpURL }

func (s *Service) MCPHandler() http.Handler {
	s.mcpOnce.Do(func() { s.mcp = jazmemhttp.NewMCPHandler(s.Memory) })
	return s.mcp
}

// APIHandler serves jazmem's full HTTP API; jaz mounts it under /jazmem so
// the jazmem CLI can target the running server instead of the database file.
func (s *Service) APIHandler() http.Handler {
	s.apiOnce.Do(func() { s.api = jazmemhttp.NewAPIHandler(s.Memory) })
	return s.api
}

// Scheduler runs jazmem's maintenance loop with live start/stop. The
// yaml-level allowed flag stays a hard off switch.
type Scheduler struct {
	memory  *jazmem.Memory
	log     *log.Logger
	allowed bool

	mu     sync.Mutex
	cancel context.CancelFunc
	done   chan struct{}
}

func NewScheduler(memory *jazmem.Memory, allowed bool, logger *log.Logger) *Scheduler {
	return &Scheduler{memory: memory, log: logger.WithPrefix("memory"), allowed: allowed}
}

func (s *Scheduler) Start() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.allowed || s.cancel != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	s.cancel = cancel
	s.done = done
	go func() {
		defer func() {
			cancel()
			s.mu.Lock()
			defer s.mu.Unlock()
			s.cancel = nil
			close(done)
		}()
		if err := s.memory.StartScheduler(ctx); err != nil && ctx.Err() == nil {
			s.log.Error("scheduler stopped", "error", err)
		}
	}()
}

func (s *Scheduler) Stop() {
	s.mu.Lock()
	done := s.done
	if s.cancel != nil {
		s.cancel()
	}
	s.mu.Unlock()
	if done != nil {
		<-done
	}
}

func (s *Scheduler) Running() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cancel != nil
}
