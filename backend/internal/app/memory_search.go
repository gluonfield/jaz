package app

import (
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/memorysearch"
	"github.com/gluonfield/jaz/backend/internal/memoryservice"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func ConfigureMemorySearch(memory *memoryservice.Service, store *sqlitestore.Store, manager *acp.Manager) {
	memory.SetSearcher(memorysearch.New(store, manager))
}
