package appbundle

import (
	"encoding/json"
	"errors"
	"fmt"
	"unicode/utf8"
)

type widgetNode struct {
	Type             string `json:"type"`
	PrivacySensitive bool   `json:"privacySensitive,omitempty"`
}

func (w Widget) validateNode(raw json.RawMessage, depth int, budget *int) error {
	if depth > 6 || *budget == 0 {
		return errors.New("layout exceeds 6 levels or 32 nodes")
	}
	*budget--
	var node widgetNode
	if err := json.Unmarshal(raw, &node); err != nil {
		return err
	}
	switch node.Type {
	case "vstack", "hstack", "list":
		var n struct {
			widgetNode
			Spacing  int               `json:"spacing"`
			Children []json.RawMessage `json:"children"`
		}
		if err := decodeWidgetObject(raw, &n); err != nil {
			return err
		}
		if n.Spacing < 0 || n.Spacing > 16 || len(n.Children) < 1 || len(n.Children) > 8 {
			return errors.New("expected 1–8 children and spacing 0–16")
		}
		for i, child := range n.Children {
			if err := w.validateNode(child, depth+1, budget); err != nil {
				return fmt.Errorf("%s child %d: %w", node.Type, i+1, err)
			}
		}
	case "text":
		var n struct {
			widgetNode
			Text  string `json:"text"`
			Style string `json:"style"`
		}
		if err := decodeWidgetObject(raw, &n); err != nil {
			return err
		}
		if n.Text == "" || utf8.RuneCountInString(n.Text) > 120 {
			return errors.New("expected text of 1–120 characters")
		}
		switch n.Style {
		case "", "title", "headline", "body", "caption":
		default:
			return fmt.Errorf("invalid text style %q", n.Style)
		}
	case "metric", "progress":
		var n struct {
			widgetNode
			Value *int   `json:"value"`
			Field string `json:"field"`
			Goal  *int   `json:"goal"`
			Unit  string `json:"unit"`
		}
		if err := decodeWidgetObject(raw, &n); err != nil {
			return err
		}
		if (n.Value == nil) == (n.Field == "") || n.Value != nil && (*n.Value < 0 || *n.Value > maxWidgetValue) {
			return errors.New("expected a value in 0–999999 or one field")
		}
		if n.Field != "" {
			kind := w.Fields[n.Field].Kind
			if kind != "counter" && !(node.Type == "metric" && kind == "cycle") {
				return fmt.Errorf("invalid %s field %q", node.Type, n.Field)
			}
		}
		if node.Type == "progress" {
			if n.Goal == nil || *n.Goal < 1 || *n.Goal > maxWidgetValue || n.Unit != "" {
				return errors.New("progress needs a positive goal and no unit")
			}
		} else if n.Goal != nil || utf8.RuneCountInString(n.Unit) > 12 {
			return errors.New("metric accepts a unit of up to 12 characters and no goal")
		}
	case "chart", "sparkline":
		var n struct {
			widgetNode
			Values []int `json:"values"`
		}
		if err := decodeWidgetObject(raw, &n); err != nil {
			return err
		}
		if len(n.Values) < 2 || len(n.Values) > 30 {
			return errors.New("expected 2–30 samples")
		}
		for _, v := range n.Values {
			if v < 0 || v > maxWidgetValue {
				return errors.New("sample outside 0–999999")
			}
		}
	case "symbol":
		var n struct {
			widgetNode
			Name string `json:"name"`
		}
		if err := decodeWidgetObject(raw, &n); err != nil {
			return err
		}
		if len(n.Name) > 64 || !symbolName.MatchString(n.Name) {
			return errors.New("invalid SF Symbol name")
		}
	case "spacer", "divider":
		return decodeWidgetObject(raw, &node)
	case "checkbox", "toggle", "button":
		return w.validateControl(raw)
	default:
		return fmt.Errorf("unknown node type %q", node.Type)
	}
	return nil
}

func (w Widget) validateControl(raw json.RawMessage) error {
	var n struct {
		widgetNode
		Text   string `json:"text"`
		Field  string `json:"field"`
		Action string `json:"action"`
	}
	if err := decodeWidgetObject(raw, &n); err != nil {
		return err
	}
	if n.Text == "" || utf8.RuneCountInString(n.Text) > 48 {
		return errors.New("expected control label of 1–48 characters")
	}
	if n.Type != "button" {
		if n.Action != "" || w.Fields[n.Field].Kind != "toggle" {
			return errors.New("checkbox and toggle require a toggle field and no action")
		}
		n.Action = "toggle"
	} else {
		switch n.Action {
		case "open", "review":
			if n.Field != "" || n.Action == "review" && w.Tool == "" {
				return errors.New("open and review take no field, review requires an approved tool")
			}
			return nil
		case "increment", "decrement":
			if w.Fields[n.Field].Kind != "counter" {
				return errors.New("increment and decrement require a counter field")
			}
		case "cycle":
			if w.Fields[n.Field].Kind != "cycle" {
				return errors.New("cycle requires a cycle field")
			}
		default:
			return fmt.Errorf("invalid button action %q", n.Action)
		}
	}
	w.controls[widgetControl{n.Action, n.Field}] = true
	return nil
}
