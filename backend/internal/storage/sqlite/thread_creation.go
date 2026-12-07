package sqlite

import (
	"context"
	"database/sql"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
)

func (s *Store) CreateThread(ctx context.Context, input storage.CreateSession, creation storage.ThreadCreation, prepare func(*storage.Session) error) (storage.ThreadCreationResult, error) {
	key := threaddb.InsertThreadCreationKeyParams{
		WorkspaceID: storage.NormalizeWorkspaceID(input.WorkspaceID), ActorID: creation.ActorID,
		RequestKey: creation.Key, Fingerprint: creation.Fingerprint,
	}
	if key.RequestKey != "" {
		release, err := s.reserveCreationKey(ctx, creationScope{key.WorkspaceID, key.ActorID, key.RequestKey})
		if err != nil {
			return storage.ThreadCreationResult{}, err
		}
		defer release()

		prior, err := threaddb.New(s.db).GetThreadCreationKey(ctx, threaddb.GetThreadCreationKeyParams{
			WorkspaceID: key.WorkspaceID, ActorID: key.ActorID, RequestKey: key.RequestKey,
		})
		switch err {
		case nil:
			if prior.Fingerprint != key.Fingerprint {
				return storage.ThreadCreationResult{}, storage.ErrThreadCreationConflict
			}
			session, err := s.LoadSession(prior.ThreadID)
			return storage.ThreadCreationResult{Session: session, OpeningTurnID: prior.OpeningTurnID, Replayed: true}, err
		case sql.ErrNoRows:
		default:
			return storage.ThreadCreationResult{}, err
		}
	}
	s.writeMu.Lock()
	session, err := s.newSessionLocked(input)
	if err == nil {
		s.creationSlugs[session.Slug] = struct{}{}
	}
	s.writeMu.Unlock()
	if err != nil {
		return storage.ThreadCreationResult{}, err
	}
	slug := session.Slug
	defer func() {
		s.writeMu.Lock()
		delete(s.creationSlugs, slug)
		s.writeMu.Unlock()
	}()
	if creation.Opening != nil {
		session.QueuedMessages = []storage.QueuedMessage{*creation.Opening}
	}
	if err := prepare(&session); err != nil {
		return storage.ThreadCreationResult{}, err
	}
	if len(session.QueuedMessages) > 0 {
		key.OpeningTurnID = session.QueuedMessages[0].ID
	}
	key.ThreadID = session.ID
	s.writeMu.Lock()
	err = s.insertNewSessionLocked(session, input.Commitment, &key)
	s.writeMu.Unlock()
	if err != nil {
		return storage.ThreadCreationResult{}, err
	}
	s.mirrorSession(session)
	return storage.ThreadCreationResult{Session: session, OpeningTurnID: key.OpeningTurnID}, nil
}

type creationScope struct {
	workspace string
	actor     string
	key       string
}

func (s *Store) reserveCreationKey(ctx context.Context, scope creationScope) (func(), error) {
	for {
		s.writeMu.Lock()
		done := s.creationKeys[scope]
		if done == nil {
			done = make(chan struct{})
			s.creationKeys[scope] = done
			s.writeMu.Unlock()
			return func() {
				s.writeMu.Lock()
				delete(s.creationKeys, scope)
				close(done)
				s.writeMu.Unlock()
			}, nil
		}
		s.writeMu.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}
