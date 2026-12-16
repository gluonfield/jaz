package appbundle

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	WidgetPath     = "widget.json"
	MaxWidgetBytes = 16 << 10
	maxWidgetValue = 999999
	maxFields      = 16
)

type Widget struct {
	Format string                 `json:"format"`
	Small  json.RawMessage        `json:"small"`
	Medium json.RawMessage        `json:"medium,omitempty"`
	Large  json.RawMessage        `json:"large,omitempty"`
	Fields map[string]WidgetField `json:"fields,omitempty"`
	Tool   string                 `json:"tool,omitempty"`

	controls map[widgetControl]bool
}

type WidgetField struct {
	Kind    string   `json:"kind"`
	Initial *int     `json:"initial"`
	Max     *int     `json:"max,omitempty"`
	Step    *int     `json:"step,omitempty"`
	Choices []string `json:"choices,omitempty"`
}

type widgetControl struct {
	kind, field string
}

var (
	fieldName  = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)
	symbolName = regexp.MustCompile(`^[a-z0-9]+(\.[a-z0-9]+)*$`)
)

func ReadPublishedWidget(r io.Reader, digest string, capabilities, tools []string) (Widget, error) {
	data, err := io.ReadAll(io.LimitReader(r, MaxWidgetBytes+1))
	if err != nil {
		return Widget{}, err
	}
	if sha256HexBytes(data) != digest {
		return Widget{}, ErrInvalidManifest
	}
	w, err := ParseWidget(data, capabilities, tools)
	if err != nil {
		return Widget{}, ErrInvalidManifest
	}
	return w, nil
}

func ParseWidget(data []byte, capabilities, tools []string) (Widget, error) {
	var w Widget
	if err := readWidgetJSON(data, &w); err != nil {
		return Widget{}, err
	}
	if w.Format != "jaz-widget/2" || w.Small == nil {
		return Widget{}, errors.New("expected jaz-widget/2 with a small layout")
	}
	if w.Tool != "" && (!slices.Contains(capabilities, CapToolsCall) || !slices.Contains(tools, w.Tool)) {
		return Widget{}, fmt.Errorf("tool %q requires tools:call and allowed_tools", w.Tool)
	}
	if len(w.Fields) > maxFields || len(w.Fields) > 0 && !slices.Contains(capabilities, CapStoragePersonal) {
		return Widget{}, errors.New("up to 16 fields require storage:personal")
	}
	for name, f := range w.Fields {
		if !f.valid() {
			return Widget{}, fmt.Errorf("invalid widget field %q", name)
		}
	}
	w.controls = make(map[widgetControl]bool)
	for size, layout := range map[string]json.RawMessage{"small": w.Small, "medium": w.Medium, "large": w.Large} {
		if layout != nil {
			budget := 32
			if err := w.validateNode(layout, 1, &budget); err != nil {
				return Widget{}, fmt.Errorf("%s layout: %w", size, err)
			}
		}
	}
	return w, nil
}

func (f WidgetField) valid() bool {
	if f.Initial == nil || *f.Initial < 0 {
		return false
	}
	switch f.Kind {
	case "counter":
		return f.Max != nil && *f.Max > 0 && *f.Max <= maxWidgetValue && *f.Initial <= *f.Max &&
			(f.Step == nil || *f.Step > 0 && *f.Step <= *f.Max) && f.Choices == nil
	case "toggle":
		return f.Max == nil && f.Step == nil && f.Choices == nil && *f.Initial <= 1
	case "cycle":
		if f.Max != nil || f.Step != nil || len(f.Choices) < 2 || len(f.Choices) > 8 || *f.Initial >= len(f.Choices) {
			return false
		}
		for i, s := range f.Choices {
			if utf8.RuneCountInString(s) > 24 || slices.Contains(f.Choices[:i], s) {
				return false
			}
		}
		return true
	}
	return false
}

func decodeWidgetObject(data []byte, dst any) error {
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	return d.Decode(dst)
}

// encoding/json accepts duplicate and case-folded keys and silently decodes
// null into scalar zero values. Neither is safe across the Go/Swift boundary.
func readWidgetJSON(data []byte, dst any) error {
	if len(data) > MaxWidgetBytes || !utf8.Valid(data) || !json.Valid(data) {
		return errors.New("expected one UTF-8 JSON object of at most 16 KiB")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	_, state := dst.(*map[string]int)
	if err := checkWidgetTokens(d, 0, state); err != nil {
		return err
	}
	return decodeWidgetObject(data, dst)
}

func checkWidgetTokens(d *json.Decoder, depth int, fieldKeys bool) error {
	if depth > 16 {
		return errors.New("widget JSON nested too deeply")
	}
	token, err := d.Token()
	if err != nil {
		return err
	}
	switch v := token.(type) {
	case nil:
		return errors.New("widget values cannot be null")
	case string:
		if v == "" || strings.TrimSpace(v) != v || strings.ContainsFunc(v, unicode.IsControl) || strings.ContainsRune(v, utf8.RuneError) {
			return errors.New("invalid widget text")
		}
	case json.Delim:
		keys := make(map[string]bool)
		for d.More() {
			var name string
			if v == '{' {
				key, err := d.Token()
				if err != nil {
					return err
				}
				name = key.(string)
				valid := fieldName.MatchString(name)
				if !fieldKeys {
					valid = name == "privacySensitive" || valid && name != "privacysensitive"
				}
				if keys[name] || !valid {
					return fmt.Errorf("duplicate or invalid key %q", name)
				}
				keys[name] = true
			}
			if err := checkWidgetTokens(d, depth+1, depth == 0 && name == "fields"); err != nil {
				return err
			}
		}
		_, err = d.Token()
	}
	return err
}
