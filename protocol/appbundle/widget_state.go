package appbundle

import (
	"encoding/json"
	"errors"
)

const WidgetKey = "widget.state"

var ErrWidgetState = errors.New("widget.state must be a JSON object of up to 16 named integers in 0–999999")

type WidgetGrant struct {
	Snapshot WidgetSnapshot `json:"snapshot"`
	Ticket   string         `json:"ticket"`
	Expires  int64          `json:"expires"`
}

type WidgetSnapshot struct {
	ID       string         `json:"id"`
	Title    string         `json:"title"`
	Bundle   string         `json:"bundle"`
	Widget   Widget         `json:"widget"`
	Revision int64          `json:"revision"`
	State    map[string]int `json:"state,omitempty"`
	ReadOnly bool           `json:"readOnly,omitempty"`
}

type WidgetAction struct {
	Revision    int64
	Kind, Field string
}

func parseWidgetState(value string) (map[string]int, error) {
	var state map[string]int
	if readWidgetJSON([]byte(value), &state) != nil || len(state) > maxFields {
		return nil, ErrWidgetState
	}
	for _, n := range state {
		if n < 0 || n > maxWidgetValue {
			return nil, ErrWidgetState
		}
	}
	return state, nil
}

func ValidateWidgetState(value string) error {
	_, err := parseWidgetState(value)
	return err
}

// Re-publication may remove fields or narrow their ranges. Only project values
// the current layout declares and can display.
func (s *WidgetSnapshot) LoadState(value string, revision int64) error {
	var stored map[string]int
	if revision != 0 {
		var err error
		stored, err = parseWidgetState(value)
		if err != nil {
			return err
		}
	}
	s.State = make(map[string]int, len(s.Widget.Fields))
	s.Revision = revision
	for key, f := range s.Widget.Fields {
		n, ok := stored[key]
		if !ok || n > f.limit() {
			n = *f.Initial
		}
		s.State[key] = n
	}
	return nil
}

func (f WidgetField) limit() int {
	switch f.Kind {
	case "toggle":
		return 1
	case "cycle":
		return len(f.Choices) - 1
	default:
		return *f.Max
	}
}

func (s *WidgetSnapshot) Apply(a WidgetAction) (string, error) {
	n, ok := s.State[a.Field]
	if !ok || s.ReadOnly || a.Revision != s.Revision || !s.Widget.controls[widgetControl{a.Kind, a.Field}] {
		return "", errors.New("stale or unavailable widget action")
	}
	f := s.Widget.Fields[a.Field]
	switch a.Kind {
	case "toggle", "cycle":
		n = (n + 1) % (f.limit() + 1)
	case "increment", "decrement":
		step := 1
		if f.Step != nil {
			step = *f.Step
		}
		if a.Kind == "decrement" {
			step = -step
		}
		n += step
		if n < 0 || n > f.limit() {
			return "", errors.New("widget action outside bounds")
		}
	}
	s.State[a.Field] = n
	data, err := json.Marshal(s.State)
	return string(data), err
}
