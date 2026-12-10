package app

import (
	"context"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/acpadapter"
	"go.uber.org/fx"
)

func StartACPAdapterUpgrades(lc fx.Lifecycle, source acp.AgentConfigSource, catalog acp.AgentCatalog, adapters *acpadapter.Manager, logger *log.Logger) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	lc.Append(fx.Hook{
		OnStart: func(context.Context) error {
			go func() {
				defer close(done)
				names, err := source.EnabledAgentNames()
				if err != nil {
					logger.Warn("read enabled ACP agents for upgrades", "error", err)
					return
				}
				for _, name := range names {
					if ctx.Err() != nil {
						return
					}
					cfg, ok := catalog.Agent(name)
					if !ok || cfg.ManagedAdapter == "" {
						continue
					}
					if err := adapters.UpgradeInstalled(ctx, cfg.ManagedAdapter); err != nil && ctx.Err() == nil {
						logger.Warn("upgrade managed ACP adapter", "agent", name, "error", err)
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
