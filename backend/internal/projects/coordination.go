package projects

import (
	"errors"
	"sync"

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
	coordinators, err := s.projectCoordinators()
	if err != nil {
		return err
	}
	if other := coordinators[botID]; other != "" && other != id {
		return ErrCoordinatorUnavailable
	}
	return nil
}

// ProjectOf resolves the project a thread works in, including older delegated
// threads that have no project of their own.
func (s *Service) ProjectOf(session storage.Session) (string, error) {
	return effectiveProject(session, s.store.LoadSession, s.projectCoordinators)
}

func (s *Service) SessionsInProject(id string, sessions []storage.Session) ([]storage.Session, error) {
	coordinators := sync.OnceValues(s.projectCoordinators)
	byID := make(map[string]storage.Session, len(sessions))
	for _, session := range sessions {
		byID[session.ID] = session
	}
	load := func(id string) (storage.Session, error) {
		session, ok := byID[id]
		if !ok {
			return s.store.LoadSession(id)
		}
		return session, nil
	}
	var members []storage.Session
	for _, session := range sessions {
		projectID, err := effectiveProject(session, load, coordinators)
		if err != nil {
			return nil, err
		}
		if projectID == id {
			members = append(members, session)
		}
	}
	return members, nil
}

func effectiveProject(session storage.Session, load func(string) (storage.Session, error), coordinators func() (map[string]string, error)) (string, error) {
	if storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID {
		return session.SpaceID, nil
	}
	var owners []string
	seen := map[string]bool{}
	for !seen[session.ID] {
		if session.SpaceID != "" {
			return session.SpaceID, nil
		}
		seen[session.ID] = true
		if owner := session.Owner(); owner != "" {
			owners = append(owners, owner)
		}
		if session.ParentID == "" {
			break
		}
		parent, err := load(session.ParentID)
		if errors.Is(err, storage.ErrSessionNotFound) {
			break
		}
		if err != nil {
			return "", err
		}
		if storage.NormalizeWorkspaceID(parent.WorkspaceID) != storage.LocalWorkspaceID {
			break
		}
		session = parent
	}
	if len(owners) == 0 {
		return "", nil
	}
	byBot, err := coordinators()
	if err != nil {
		return "", err
	}
	for _, owner := range owners {
		if id := byBot[owner]; id != "" {
			return id, nil
		}
	}
	return "", nil
}

func (s *Service) projectCoordinators() (map[string]string, error) {
	list, err := s.all()
	if err != nil {
		return nil, err
	}
	byBot := make(map[string]string)
	for _, p := range list {
		if p.CoordinatorBotID != "" {
			byBot[p.CoordinatorBotID] = p.ID
		}
	}
	return byBot, nil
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
