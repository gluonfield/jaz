package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type InstructionsStore struct {
	cloud    *Service
	fallback instructions.Store
}

func NewInstructionsStore(cloud *Service, fallback instructions.Store) instructions.Store {
	return &InstructionsStore{cloud: cloud, fallback: fallback}
}

func usesLocalFallback(key instructions.Key) bool {
	return key.Scope == instructions.ScopeBot || (key.Scope == instructions.ScopeUser && key.Kind == instructions.KindBots)
}

func resolveCloudInstructionKey(acc storage.CloudAccount, key instructions.Key) instructions.Key {
	if key.OrgID == "" {
		key.OrgID = acc.OrgID
	}
	if key.ScopeID == "" {
		switch key.Scope {
		case instructions.ScopeOrg:
			key.ScopeID = key.OrgID
		case instructions.ScopeUser:
			key.ScopeID = acc.UserID
		}
	}
	return key
}

func (s *InstructionsStore) Get(ctx context.Context, key instructions.Key) (instructions.Document, error) {
	if err := key.Validate(); err != nil {
		return instructions.Document{}, err
	}
	acc, _, ok := s.cloud.accountForContext(ctx)
	if !ok || usesLocalFallback(key) {
		return s.fallback.Get(ctx, key)
	}
	resolved := resolveCloudInstructionKey(acc, key)
	scope, kind := string(resolved.Scope), string(resolved.Kind)
	if personalMemory(scope, kind) {
		doc, err := s.cloud.fetchInstruction(ctx, acc, scope, resolved.ScopeID, kind)
		return instructionDocument(resolved, doc), err
	}
	rec, _, err := s.cloud.store.GetCloudInstruction(ctx, acc.ID, resolved.OrgID, scope, resolved.ScopeID, kind)
	return instructionDocument(resolved, rec), err
}

func instructionDocument(key instructions.Key, doc storage.CloudInstruction) instructions.Document {
	return instructions.Document{Key: key, Content: doc.BodyMD, Version: doc.Version, UpdatedAt: doc.UpdatedAt}
}

func (s *InstructionsStore) Save(ctx context.Context, key instructions.Key, content, expectedVersion string) (instructions.Document, error) {
	if err := key.Validate(); err != nil {
		return instructions.Document{}, err
	}
	acc, gen, ok := s.cloud.accountForContext(ctx)
	if !ok || usesLocalFallback(key) {
		return s.fallback.Save(ctx, key, content, expectedVersion)
	}
	resolved := resolveCloudInstructionKey(acc, key)
	saved, err := s.cloud.saveInstructionForAccount(ctx, acc, gen, string(resolved.Scope), resolved.ScopeID, string(resolved.Kind), content, expectedVersion)
	if upstream, ok := errors.AsType[*UpstreamError](err); ok && upstream.StatusCode == http.StatusConflict {
		var conflict struct {
			Current *storage.CloudInstruction `json:"current"`
		}
		if json.Unmarshal(upstream.Body, &conflict) == nil && conflict.Current != nil {
			current := *conflict.Current
			current.OrgID, current.Scope, current.ScopeID, current.Kind = acc.OrgID, string(resolved.Scope), resolved.ScopeID, string(resolved.Kind)
			s.cloud.mirrorInstruction(ctx, gen, acc.ID, current)
			return instructionDocument(resolved, current), instructions.ErrConflict
		}
	}
	return instructionDocument(resolved, saved), err
}

func personalMemory(scope, kind string) bool {
	return scope == "user" && (kind == "long_term" || kind == "short_term")
}

func (s *Service) fetchInstruction(ctx context.Context, acc storage.CloudAccount, scope, scopeID, kind string) (storage.CloudInstruction, error) {
	doc, err := s.clientFor(acc.ID).getInstruction(ctx, acc.BaseURL, s.latestToken(acc), scope, scopeID, kind)
	doc.OrgID = acc.OrgID
	return doc, err
}

func (s *Service) mirrorInstruction(ctx context.Context, gen uint64, accountID string, doc storage.CloudInstruction) {
	if personalMemory(doc.Scope, doc.Kind) {
		return
	}
	_ = s.persistSync(gen, func() error {
		return s.store.UpsertCloudInstruction(ctx, accountID, doc)
	})
}

func (s *Service) GetInstruction(ctx context.Context, scope, scopeID, kind string) (storage.CloudInstruction, error) {
	acc, gen, ok := s.activeAccountWithGen()
	if !ok || acc.Token == "" {
		return storage.CloudInstruction{}, ErrNotConnected
	}
	doc, err := s.fetchInstruction(ctx, acc, scope, scopeID, kind)
	if err != nil {
		if personalMemory(scope, kind) {
			return storage.CloudInstruction{}, err
		}
		if cached, found, cacheErr := s.store.GetCloudInstruction(ctx, acc.ID, acc.OrgID, scope, scopeID, kind); cacheErr == nil && found {
			return cached, nil
		}
		return storage.CloudInstruction{}, err
	}
	s.mirrorInstruction(ctx, gen, acc.ID, doc)
	return doc, nil
}

func (s *Service) SaveInstruction(ctx context.Context, scope, scopeID, kind, bodyMD, expectedVersion string) (storage.CloudInstruction, error) {
	acc, gen, ok := s.activeAccountWithGen()
	if !ok || acc.Token == "" {
		return storage.CloudInstruction{}, ErrNotConnected
	}
	return s.saveInstructionForAccount(ctx, acc, gen, scope, scopeID, kind, bodyMD, expectedVersion)
}

func (s *Service) saveInstructionForAccount(ctx context.Context, acc storage.CloudAccount, gen uint64, scope, scopeID, kind, bodyMD, expectedVersion string) (storage.CloudInstruction, error) {
	saved, err := s.clientFor(acc.ID).saveInstruction(ctx, acc.BaseURL, s.latestToken(acc), scope, scopeID, kind, bodyMD, expectedVersion)
	if err != nil {
		return saved, err
	}
	saved.OrgID = acc.OrgID
	s.mirrorInstruction(ctx, gen, acc.ID, saved)
	return saved, nil
}
