package sqlite

import (
	"context"
	"database/sql"
	"net/url"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func ReadWorktreeSessions(root string) ([]storage.Session, error) {
	path, err := filepath.Abs(filepath.Join(root, "jaz.sqlite"))
	if err != nil {
		return nil, err
	}
	dsn := url.URL{Scheme: "file", Path: "/" + strings.TrimPrefix(filepath.ToSlash(path), "/"), RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return nil, err
	}
	defer db.Close()
	var all []storage.Session
	for _, archived := range []bool{false, true} {
		sessions, err := listSessions(context.Background(), db, storage.SessionFilter{IncludeChildren: true, IncludeSourced: true, Archived: archived})
		if err != nil {
			return nil, err
		}
		all = append(all, sessions...)
	}
	return all, nil
}
