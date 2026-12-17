package bots

import (
	"context"
	"errors"
	"time"

	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/botdoc"
)

var ErrFileChanged = instructions.ErrConflict

type File = botdoc.Document

type DocumentReader interface {
	GetLocalInstruction(context.Context, string, string, string) (storage.LocalInstruction, bool, error)
}

func ReadDocument(ctx context.Context, store DocumentReader, id string, kind botdoc.Kind) (File, error) {
	doc, _, err := store.GetLocalInstruction(ctx, "bot", id, string(kind))
	return kind.Document(doc.BodyMD, doc.Version, doc.UpdatedAt), err
}

func (s *Service) Files(ctx context.Context, botID string) ([]File, error) {
	if !isBotInWorkspace(s.store, botID, s.ActiveWorkspaceID()) {
		return nil, storage.ErrBotNotFound
	}
	files := make([]File, 0, len(botdoc.Kinds))
	for _, kind := range botdoc.Kinds {
		doc, err := ReadDocument(ctx, s.store, botID, kind)
		if err != nil {
			return nil, err
		}
		files = append(files, doc)
	}
	return files, nil
}

func (s *Service) SaveFile(ctx context.Context, botID, name string, edit botdoc.Edit) (File, error) {
	if !isBotInWorkspace(s.store, botID, s.ActiveWorkspaceID()) {
		return File{}, storage.ErrBotNotFound
	}
	kind, err := botdoc.FromName(name)
	if err != nil {
		return File{}, err
	}
	return s.saveDocument(ctx, botID, kind, edit, "file_edited")
}

func (s *Service) saveDocument(ctx context.Context, id string, kind botdoc.Kind, edit botdoc.Edit, activity string) (File, error) {
	if len(edit.Content) > botdoc.MaxBytes {
		return File{}, errors.New("bot document too large")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	events := []sessionevents.Event{{
		SessionID: id, Type: sessionevents.TypeBotActivity, At: now,
		BotActivity: &sessionevents.BotActivityEvent{Kind: activity, Label: kind.Label()},
	}}
	rec, conflict, err := s.store.SaveLocalInstruction(ctx, storage.LocalInstruction{
		Scope: "bot", ScopeID: id, Kind: string(kind), BodyMD: edit.Content,
		Version: instructions.Digest([]byte(edit.Content)), UpdatedAt: now,
	}, edit.Version, events...)
	if conflict {
		err = ErrFileChanged
	}
	if err == nil {
		s.events.Publish(events[0])
	}
	return kind.Document(rec.BodyMD, rec.Version, rec.UpdatedAt), err
}
