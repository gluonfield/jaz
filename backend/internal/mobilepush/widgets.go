package mobilepush

import (
	"context"
	"errors"
	"slices"
)

var widgetPayload = map[string]any{"aps": map[string]bool{"content-changed": true}}

func (s *Service) WidgetChanged(appID string) {
	if !s.Enabled() {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.widgets == nil {
		s.widgets = make(map[string]bool)
	}
	s.widgets[appID] = true
}

func (s *Service) takeWidgetChanges() map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := s.widgets
	s.widgets = nil
	return changed
}

func (s *Service) sendWidgets(ctx context.Context, id string, d deviceRegistration, changed map[string]bool) error {
	if d.WidgetToken == "" || !slices.ContainsFunc(d.WidgetApps, func(id string) bool { return changed[id] }) {
		return nil
	}
	err := s.sender.Send(ctx, d.WidgetToken, d.Environment, "widgets", "widgets", widgetPayload)
	if !errors.Is(err, ErrInvalidToken) {
		return err
	}
	return s.update(id, func(current *deviceRegistration) {
		if current.WidgetToken == d.WidgetToken && current.Environment == d.Environment {
			current.WidgetToken = ""
			current.WidgetApps = nil
		}
	})
}
