package appbundle

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	WidgetPath     = "widget.json"
	MaxWidgetBytes = 4096
	MaxWidgetValue = 999999
)

type Widget struct {
	Format  string      `json:"format"`
	Unit    string      `json:"unit"`
	Value   int         `json:"value"`
	Goal    int         `json:"goal"`
	Step    int         `json:"step,omitempty"`
	History []int       `json:"history,omitempty"`
	Rows    []WidgetRow `json:"rows,omitempty"`
	Tool    string      `json:"tool,omitempty"`
}

type WidgetRow struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

func ParseWidget(data []byte, capabilities, tools []string) (Widget, error) {
	var w Widget
	if len(data) > MaxWidgetBytes || !utf8.Valid(data) {
		return w, errors.New("expected up to 4096 bytes of UTF-8")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(&w); err != nil {
		return w, err
	}
	if d.Decode(new(any)) != io.EOF || w.Format != "jaz-widget/1" {
		return w, errors.New("expected one jaz-widget/1 object")
	}
	validText := func(s string, limit int) bool {
		return s != "" && strings.TrimSpace(s) == s && utf8.RuneCountInString(s) <= limit && !strings.ContainsFunc(s, unicode.IsControl)
	}
	if !validText(w.Unit, 12) || w.Value < 0 || w.Value > MaxWidgetValue || w.Goal < 1 || w.Goal > MaxWidgetValue || w.Step < 0 || w.Step > w.Goal {
		return w, errors.New("invalid unit, value, goal or step")
	}
	if len(w.History) != 0 && len(w.History) != 7 || len(w.Rows) > 3 {
		return w, errors.New("expected seven history samples and up to three rows")
	}
	for _, n := range w.History {
		if n < 0 || n > MaxWidgetValue {
			return w, errors.New("invalid history sample")
		}
	}
	for _, row := range w.Rows {
		if !validText(row.Label, 32) || !validText(row.Value, 20) {
			return w, errors.New("invalid detail row")
		}
	}
	if w.Step != 0 && !slices.Contains(capabilities, CapStoragePersonal) {
		return w, errors.New("step requires storage:personal")
	}
	if w.Tool != "" && (!slices.Contains(capabilities, CapToolsCall) || !slices.Contains(tools, w.Tool)) {
		return w, fmt.Errorf("tool %q requires tools:call and allowed_tools", w.Tool)
	}
	return w, nil
}
