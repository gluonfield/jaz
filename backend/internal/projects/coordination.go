package projects

import (
	"errors"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// checkCoordinator refuses a bot that cannot coordinate project id: one that
// is missing, a group, from another workspace, or already coordinating another
// project. An empty bot unbinds.
func (s *Service) checkCoordinator(id, botID string) error {
	if botID == "" {
		return nil
	}
	bot, err := s.store.LoadBot(botID)
	if errors.Is(err, storage.ErrBotNotFound) {
		return ErrCoordinatorNotFound
	}
	if err != nil {
		return err
	}
	if bot.Kind != "bot" || bot.WorkspaceID != storage.LocalWorkspaceID {
		return ErrCoordinatorUnavailable
	}
	other, err := s.coordinated(botID)
	if err != nil {
		return err
	}
	if other != "" && other != id {
		return ErrCoordinatorUnavailable
	}
	return nil
}

// ProjectOf is the project a thread works in: its own, or else the one the
// Local bot it works for coordinates.
func (s *Service) ProjectOf(session storage.Session) (string, error) {
	if session.SpaceID != "" || storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID {
		return session.SpaceID, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.coordinated(session.Owner())
}

func (s *Service) coordinated(botID string) (string, error) {
	if botID == "" {
		return "", nil
	}
	for _, archived := range []bool{false, true} {
		list, err := s.List(archived)
		if err != nil {
			return "", err
		}
		for _, p := range list {
			if p.CoordinatorBotID == botID {
				return p.ID, nil
			}
		}
	}
	return "", nil
}

// Hold says why the project holds its routines' runs: it is paused or
// archived.
func (s *Service) Hold(id string) (string, error) {
	p, err := s.read(id)
	switch {
	case err != nil:
		return "", err
	case p.Archived:
		return "Waiting while this project is archived.", nil
	case p.Paused:
		return "Waiting until this project is resumed.", nil
	}
	return "", nil
}

// Changed tells the project's live overview to refresh.
func (s *Service) Changed(id string) {
	s.events.Publish(sessionevents.Event{SessionID: id, Type: sessionevents.TypeProject})
}
