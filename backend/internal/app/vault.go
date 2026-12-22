package app

import (
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/browsercontrol"
	"github.com/gluonfield/jaz/backend/internal/jaztools"
	"github.com/gluonfield/jaz/backend/internal/vault"
)

func ConfigureVaultTools(jaz *jaztools.Service, service *vault.Service, backend *browsercontrol.ConfiguredBackend, manager *acp.Manager) {
	jaz.SetVault(service, backend, manager)
}
