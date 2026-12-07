package app

import (
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/memorydream"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jazmem/pkg/jazmem"
)

func ConfigureMemoryDreamRunner(memory *jazmem.Memory, store *sqlitestore.Store, manager *acp.Manager, queue MemorySourceQueue) {
	memory.SetDreamRunner(memorydream.New(store, manager, queue.Queue))
}
