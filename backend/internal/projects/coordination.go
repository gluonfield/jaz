package projects

import (
	"errors"
	"slices"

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

// ProjectOf resolves the project a thread works in, including older delegated
// threads that have no project of their own.
func (s *Service) ProjectOf(session storage.Session) (string, error) {
	return effectiveProject(session, s.store.LoadSession, s.coordinated)
}

func (s *Service) SessionsInProject(id string, sessions []storage.Session) ([]storage.Session, error) {
	projects, err := s.all()
	if err != nil {
		return nil, err
	}
	byBot := make(map[string]string)
	for _, p := range projects {
		if p.CoordinatorBotID != "" {
			byBot[p.CoordinatorBotID] = p.ID
		}
	}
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
	coordinated := func(botID string) (string, error) {
		return byBot[botID], nil
	}
	var members []storage.Session
	for _, session := range sessions {
		projectID, err := effectiveProject(session, load, coordinated)
		if err != nil {
			return nil, err
		}
		if projectID == id {
			members = append(members, session)
		}
	}
	return members, nil
}

func effectiveProject(session storage.Session, load func(string) (storage.Session, error), coordinated func(string) (string, error)) (string, error) {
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
		if owner := session.Owner(); owner != "" && !slices.Contains(owners, owner) {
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
	for _, owner := range owners {
		if id, err := coordinated(owner); id != "" || err != nil {
			return id, err
		}
	}
	return "", nil
}

func (s *Service) coordinated(botID string) (string, error) {
	if botID == "" {
		return "", nil
	}
	list, err := s.all()
	if err != nil {
		return "", err
	}
	for _, p := range list {
		if p.CoordinatorBotID == botID {
			return p.ID, nil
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
