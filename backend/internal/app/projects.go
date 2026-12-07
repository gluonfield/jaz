package app

import (
	"context"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/projects"
)

// MigrateLegacyProjects moves saved Local folders into Projects before the
// server takes requests. A failed run keeps the saved folders and retries on
// the next start.
func MigrateLegacyProjects(service *projects.Service, logger *log.Logger) {
	if err := service.MigrateLegacy(context.Background()); err != nil {
		logger.WithPrefix("projects").Warn("moving saved folders into projects failed", "error", err)
	}
}
