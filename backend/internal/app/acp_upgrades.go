package app

import (
	"context"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/acpadapter"
	"go.uber.org/fx"
)

func StartACPAdapterUpgrades(lc fx.Lifecycle, source acp.AgentConfigSource, catalog acp.AgentCatalog, adapters *acpadapter.Manager, logger *log.Logger) {
	names, err := source.EnabledAgentNames()
	if err != nil {
		logger.Warn("read enabled ACP agents for upgrades", "error", err)
		return
	}
	var queue []string
	for _, name := range names {
		cfg, _ := catalog.Agent(name)
		if cfg.ManagedAdapter == "" {
			continue
		}
		queued, err := adapters.QueueUpgrade(cfg.ManagedAdapter)
		if err != nil {
			logger.Warn("queue managed ACP upgrade", "adapter", cfg.ManagedAdapter, "error", err)
		}
		if queued {
			queue = append(queue, cfg.ManagedAdapter)
		}
	}
	if len(queue) == 0 {
		return
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	lc.Append(fx.Hook{
		OnStart: func(context.Context) error {
			go func() {
				defer close(done)
				for _, adapter := range queue {
					if ctx.Err() != nil {
						return
					}
					if err := adapters.Prepare(ctx, adapter); err != nil && ctx.Err() == nil {
						logger.Warn("upgrade managed ACP adapter", "adapter", adapter, "error", err)
					}
				}
			}()
			return nil
		},
		OnStop: func(ctx context.Context) error {
			cancel()
			select {
			case <-done:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		},
	})
}
