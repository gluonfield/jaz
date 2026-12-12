package cloudsync

import (
	"context"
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
	orgID := key.OrgID
	if orgID == "" {
		orgID = acc.OrgID
	}
	scopeID := key.ScopeID
	if scopeID == "" {
		switch key.Scope {
		case instructions.ScopeOrg:
			scopeID = orgID
		case instructions.ScopeUser:
			scopeID = acc.UserID
		}
	}
	return instructions.Key{OrgID: orgID, Scope: key.Scope, ScopeID: scopeID, Kind: key.Kind}
}

func (s *InstructionsStore) Get(ctx context.Context, key instructions.Key) (instructions.Document, error) {
	if err := key.Validate(); err != nil {
		return instructions.Document{}, err
	}
	acc, ok := s.cloud.accountForContext(ctx)
	if !ok || usesLocalFallback(key) {
		return s.fallback.Get(ctx, key)
	}
	resolved := resolveCloudInstructionKey(acc, key)
	scope, kind := string(resolved.Scope), string(resolved.Kind)
	if personalMemory(scope, kind) {
		doc, err := s.cloud.getInstructionForAccount(ctx, acc, 0, scope, resolved.ScopeID, kind)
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
	acc, ok := s.cloud.accountForContext(ctx)
	if !ok || usesLocalFallback(key) {
		return s.fallback.Save(ctx, key, content, expectedVersion)
	}
	resolved := resolveCloudInstructionKey(acc, key)
	saved, err := s.cloud.saveInstructionForAccount(ctx, acc, 0, string(resolved.Scope), resolved.ScopeID, string(resolved.Kind), content, expectedVersion)
	var upstream *UpstreamError
	if errors.As(err, &upstream) && upstream.StatusCode == http.StatusConflict {
		current, err := s.cloud.getInstructionForAccount(ctx, acc, 0, string(resolved.Scope), resolved.ScopeID, string(resolved.Kind))
		if err != nil {
			return instructions.Document{}, err
		}
		return instructionDocument(resolved, current), instructions.ErrConflict
	}
	return instructionDocument(resolved, saved), err
}
