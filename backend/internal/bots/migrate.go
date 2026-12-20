package bots

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/botdoc"
)

type homeStore interface {
	DocumentReader
	RootDir() string
	ListBots() ([]storage.BotRecord, error)
	LoadSession(string) (storage.Session, error)
	ListLoops(context.Context, string) ([]loops.Loop, error)
	LoadSetting(string, string) (storage.Setting, error)
	ImportLocalInstructions(context.Context, string, []storage.LocalInstructionImport) error
}

func MigrateHomes(store homeStore) error {
	const migration = "bot_documents_v2"
	if _, err := store.LoadSetting("migrations", migration); err == nil {
		return nil
	} else if !errors.Is(err, storage.ErrSettingNotFound) {
		return err
	}
	_, err := store.LoadSetting("migrations", "bot_home_instructions_v1")
	legacy := errors.Is(err, storage.ErrSettingNotFound)
	if err != nil && !legacy {
		return err
	}
	ctx := context.Background()
	records, err := store.ListBots()
	if err != nil {
		return err
	}
	owner, global, err := syncInstructions(ctx, store)
	if err != nil {
		return err
	}
	var docs []storage.LocalInstructionImport
	for _, record := range records {
		if record.Kind != KindBot {
			continue
		}
		bot, err := store.LoadSession(record.ThreadID)
		if err != nil {
			return err
		}
		if bot.RuntimeRef == nil || bot.RuntimeRef.Cwd == "" {
			continue
		}
		for _, kind := range botdoc.Kinds {
			doc, err := homeDocument(bot.RuntimeRef.Cwd, kind, legacy)
			if err != nil {
				return err
			}
			if kind == botdoc.Instructions && bot.ID == owner && !bot.Archived {
				doc = combineRules(doc, global)
			}
			if doc.Version == "" {
				continue
			}
			var expected string
			if kind == botdoc.Instructions {
				// The database upgrade may have already moved a role here.
				saved, found, err := store.GetLocalInstruction(ctx, "bot", bot.ID, string(kind))
				if err != nil {
					return err
				}
				if found {
					doc = combineRules(saved, doc)
					expected = saved.Version
				}
			}
			doc.Scope, doc.ScopeID, doc.Kind = "bot", bot.ID, string(kind)
			docs = append(docs, storage.LocalInstructionImport{Document: doc, ExpectedVersion: expected})
		}
	}
	return store.ImportLocalInstructions(ctx, migration, docs)
}

func combineRules(first, next storage.LocalInstruction) storage.LocalInstruction {
	if first.BodyMD == "" {
		return next
	}
	if next.BodyMD == "" || strings.Contains("\n"+first.BodyMD+"\n", "\n"+next.BodyMD+"\n") {
		return first
	}
	if strings.Contains("\n"+next.BodyMD+"\n", "\n"+first.BodyMD+"\n") {
		return next
	}
	first.Origin = ""
	first.BodyMD += "\n\n" + next.BodyMD
	first.Version = instructions.Digest([]byte(first.BodyMD))
	if next.UpdatedAt.After(first.UpdatedAt) {
		first.UpdatedAt = next.UpdatedAt
	}
	return first
}

func homeDocument(home string, kind botdoc.Kind, legacy bool) (storage.LocalInstruction, error) {
	path := filepath.Join(home, kind.Filename())
	doc, err := legacyDocument(path)
	if err != nil || doc.Version != "" || !legacy || kind != botdoc.Instructions {
		return doc, err
	}
	// Pre-v1 homes must stop exposing coordinator rules to workspace agents.
	old := filepath.Join(home, "AGENTS.md")
	doc, err = legacyDocument(old)
	if err != nil || doc.Version == "" {
		return doc, err
	}
	return doc, os.Rename(old, path)
}

func legacyDocument(path string) (storage.LocalInstruction, error) {
	var doc storage.LocalInstruction
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return doc, nil
	}
	if err != nil {
		return doc, err
	}
	if !info.Mode().IsRegular() {
		return doc, fmt.Errorf("cannot import non-regular bot document %s", path)
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return doc, err
	}
	return storage.LocalInstruction{BodyMD: string(body), Version: instructions.Digest(body), UpdatedAt: info.ModTime()}, nil
}

func syncInstructions(ctx context.Context, store homeStore) (string, storage.LocalInstruction, error) {
	doc, err := legacyDocument(filepath.Join(store.RootDir(), botdoc.Instructions.Filename()))
	if err != nil || !strings.Contains(doc.BodyMD, "role is Granola-to-CRM synchronization.") {
		return "", doc, err
	}
	routines, err := store.ListLoops(ctx, storage.LocalWorkspaceID)
	if err != nil {
		return "", doc, err
	}
	var owner string
	for _, routine := range routines {
		if routine.Name == "Granola to CRM sync" && routine.BotID != "" {
			if owner != "" && owner != routine.BotID {
				return "", doc, errors.New("ambiguous owner for legacy sync instructions")
			}
			owner = routine.BotID
		}
	}
	return owner, doc, nil
}
