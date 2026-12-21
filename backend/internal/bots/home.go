package bots

import (
	"context"
	"fmt"
	"time"

	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/botdoc"
)

var ErrFileChanged = instructions.ErrConflict

type File = botdoc.Document

// DocumentTooLarge refuses content over botdoc.MaxBytes. A document already
// over the limit accepts only an edit that shortens it.
type DocumentTooLarge struct{ Kind botdoc.Kind }

func (e DocumentTooLarge) Error() string {
	return fmt.Sprintf("%s can hold up to %d KB", e.Kind.Label(), botdoc.MaxBytes>>10)
}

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

func (s *Service) ownDocument(ctx context.Context, threadID string, kind botdoc.Kind, edit *botdoc.Edit) (File, error) {
	thread, err := s.store.LoadSession(threadID)
	if err != nil || thread.Archived {
		return File{}, storage.ErrBotNotFound
	}
	id := thread.Owner()
	if thread.SourceType == storage.SourceBotMember {
		seat, err := s.store.LoadMembershipByThread(thread.ID)
		if err != nil || seat.BotID != id {
			return File{}, storage.ErrBotNotFound
		}
	} else if thread.SourceType != storage.SourceBot {
		return File{}, storage.ErrBotNotFound
	}
	if !isBotInWorkspace(s.store, id, thread.WorkspaceID) {
		return File{}, storage.ErrBotNotFound
	}
	if edit == nil {
		return ReadDocument(ctx, s.store, id, kind)
	}
	return s.saveDocument(ctx, id, kind, *edit, "file_changed")
}

func botDocument(id string, kind botdoc.Kind, content string) storage.LocalInstruction {
	return storage.LocalInstruction{
		Scope: "bot", ScopeID: id, Kind: string(kind), BodyMD: content,
		Version: instructions.Digest([]byte(content)), UpdatedAt: time.Now().UTC().Truncate(time.Millisecond),
	}
}

func (s *Service) saveDocument(ctx context.Context, id string, kind botdoc.Kind, edit botdoc.Edit, activity string) (File, error) {
	if len(edit.Content) > botdoc.MaxBytes {
		current, err := ReadDocument(ctx, s.store, id, kind)
		if err != nil {
			return File{}, err
		}
		if current.Version != edit.Version {
			return current, ErrFileChanged
		}
		if len(edit.Content) >= len(current.Content) {
			return File{}, DocumentTooLarge{Kind: kind}
		}
	}
	doc := botDocument(id, kind, edit.Content)
	events := []sessionevents.Event{{
		SessionID: id, Type: sessionevents.TypeBotActivity, At: doc.UpdatedAt,
		BotActivity: &sessionevents.BotActivityEvent{Kind: activity, Label: kind.Label()},
	}}
	rec, conflict, err := s.store.SaveLocalInstruction(ctx, doc, edit.Version, events...)
	if conflict {
		err = ErrFileChanged
	}
	if err == nil {
		s.events.Publish(events[0])
	}
	return kind.Document(rec.BodyMD, rec.Version, rec.UpdatedAt), err
}
