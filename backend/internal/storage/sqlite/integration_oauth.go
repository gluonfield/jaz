package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	oauthdb "github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/integrationoauth"
	integrationoauth "github.com/gluonfield/jaz/backend/pkg/integrations/oauth"
)

func (s *Store) LoadToken(ctx context.Context, connectionID string) (integrationoauth.Token, bool, error) {
	data, err := oauthdb.New(s.db).LoadToken(ctx, connectionID)
	if err == sql.ErrNoRows {
		return integrationoauth.Token{}, false, nil
	}
	if err != nil {
		return integrationoauth.Token{}, false, err
	}
	plain, err := s.decryptSecret(connectionID, data)
	if err != nil {
		return integrationoauth.Token{}, false, err
	}
	var token integrationoauth.Token
	if err := json.Unmarshal(plain, &token); err != nil {
		return integrationoauth.Token{}, false, err
	}
	return token, true, nil
}

func (s *Store) SaveToken(ctx context.Context, connectionID string, token integrationoauth.Token) error {
	data, err := s.tokenJSON(connectionID, token)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return oauthdb.New(s.db).SaveToken(ctx, oauthdb.SaveTokenParams{
		ConnectionID: connectionID,
		TokenJson:    data,
		UpdatedAtMs:  timeToMs(time.Now().UTC()),
	})
}

func (s *Store) tokenJSON(connectionID string, token integrationoauth.Token) (string, error) {
	data, err := json.Marshal(token)
	if err != nil {
		return "", err
	}
	return s.encryptSecret(connectionID, data)
}

func (s *Store) DeleteToken(ctx context.Context, connectionID string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return oauthdb.New(s.db).DeleteToken(ctx, connectionID)
}
