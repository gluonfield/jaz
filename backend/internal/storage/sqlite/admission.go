package sqlite

import (
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/turnengine"
)

func (s *Store) DecideTurn(id string, input storage.TurnInput) (storage.TurnDecision, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	session, err := s.loadSession(id)
	if err != nil {
		return storage.TurnDecision{}, err
	}
	out := storage.TurnDecision{Session: session}
	if r := input.Receipt; r != nil {
		var matches []turnengine.Receipt[storage.TurnReceipt]
		for _, key := range storage.TurnRequestKeys(r.RequestID, r.VoiceKey) {
			prior, found, err := s.LoadTurnReceipt(id, key)
			if err != nil {
				return out, err
			}
			if found {
				matches = append(matches, turnengine.Receipt[storage.TurnReceipt]{Key: prior, Fingerprint: prior.Fingerprint, Steered: prior.Steered, Discarded: prior.Discarded})
			}
		}
		prior, decision := turnengine.Resolve(matches, r.Fingerprint)
		switch decision {
		case turnengine.Conflict:
			return out, storage.ErrTurnRequestConflict
		case turnengine.Replay:
			out.Prior = &prior.Key
			out.Action = decision
			return out, nil
		}
	}
	out.Action = session.DecideTurn(input)
	return out, nil
}
