package app

import (
	"github.com/charmbracelet/log"
	"github.com/wins/jaz/backend/internal/projects"
)

// MigrateLegacyProjects turns saved Local folders into Projects before the
// server takes requests. A failed run keeps the saved folders and retries on
// the next start.
func MigrateLegacyProjects(service *projects.Service, logger *log.Logger) {
	if err := service.MigrateLegacy(); err != nil {
		logger.WithPrefix("projects").Warn("turning saved folders into projects failed", "error", err)
	}
}
