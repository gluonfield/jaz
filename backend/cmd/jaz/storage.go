package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"os"
	"os/signal"
	"path/filepath"

	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/worktrees"
)

func runStorage(args []string) error {
	if len(args) == 0 || args[0] != "inspect" {
		return errors.New("usage: jaz storage inspect [--workspace path]")
	}
	flags := flag.NewFlagSet("storage inspect", flag.ContinueOnError)
	workspace := flags.String("workspace", "", "server workspace")
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("storage inspect takes no positional arguments")
	}
	root, err := resolveWorkspace(workspace)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	var sessions []storage.Session
	if _, err := os.Stat(filepath.Join(root, "jaz.sqlite")); !os.IsNotExist(err) {
		sessions, err = sqlitestore.ReadWorktreeSessions(root)
		if err != nil {
			return err
		}
	}
	view, err := worktrees.Inspect(ctx, root, *workspace, sessions)
	if err != nil {
		return err
	}
	out := json.NewEncoder(os.Stdout)
	out.SetIndent("", "  ")
	return out.Encode(view)
}
