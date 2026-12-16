package appbundle

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestPackWidgetBoundaries(t *testing.T) {
	const prefix = `{"format":"jaz-widget/2","small":`
	const toggle = `{"type":"checkbox","text":"Read","field":"read"}`
	const suffix = `,"fields":{"read":{"kind":"toggle","initial":0}}}`
	m := Manifest{Format: Format, Kind: KindArtifact, Title: "Reading", Entry: "index.html"}
	pack := func(layout string) error {
		_, err := PackFiles(m, map[string][]byte{"index.html": []byte("<h1>Reading</h1>"), WidgetPath: []byte(layout)})
		return err
	}
	reject := func(layout string) {
		t.Helper()
		if err := pack(layout); !errors.Is(err, ErrInvalidManifest) {
			t.Errorf("accepted %.100q: %v", layout, err)
		}
	}
	reject(prefix + toggle + suffix)
	const review = prefix + `{"type":"button","text":"Sync","action":"review"},"tool":"sync"}`
	reject(review)
	m.Capabilities = []string{CapToolsCall, CapStoragePersonal}
	reject(review)
	m.AllowedTools = []string{"sync"}
	for _, layout := range []string{review, prefix + toggle + suffix, strings.ReplaceAll(prefix+toggle+suffix, "read", "privacysensitive")} {
		if err := pack(layout); err != nil {
			t.Fatal(err)
		}
	}
	for _, node := range []string{
		`{"type":"webview","url":"https://example.org"}`,
		`{"type":"spacer","text":"hi"}`,
		`{"type":"text","text":"hi","privacySensitive":null}`,
		`{"type":"text","text":"hi","privacysensitive":true}`,
		`{"type":"text","text":"hi","\u0074ext":"dup"}`,
		`{"Type":"text","text":"case"}`,
		`{"type":"text","text":"bad\nlabel"}`,
		`{"type":"text","text":"hi","style":"script"}`,
		`{"type":"checkbox","field":"read","text":"A","action":"toggle"}`,
		`{"type":"button","action":"increment","field":"read","text":"+"}`,
		`{"type":"button","action":"review","text":"Read"}`,
		`{"type":"button","action":"open","text":"Read","url":"jaz://settings"}`,
		`{"type":"button","action":"open","text":"Read","field":"read"}`,
		`{"type":"metric","value":1,"field":"read"}`,
		`{"type":"progress","value":0,"goal":0}`,
		`{"type":"symbol","name":"../../file"}`,
		`{"type":"chart","values":[0,-1]}`,
		`{"type":"sparkline","values":[0]}`,
		`{"type":"hstack","spacing":17,"children":[{"type":"spacer"}]}`,
		`{"type":"list","children":[]}`,
	} {
		reject(prefix + node + suffix)
	}
	for _, field := range []string{
		`{"kind":"counter","max":1}`,
		`{"kind":"counter","initial":0,"step":0,"max":1}`,
		`{"kind":"counter","initial":0,"max":1000000}`,
		`{"kind":"toggle","initial":0,"max":1}`,
		`{"kind":"toggle","initial":2}`,
		`{"kind":"cycle","initial":0,"choices":["A","A"]}`,
		`{"kind":"cycle","initial":2,"choices":["A","B"]}`,
	} {
		reject(prefix + `{"type":"divider"},"fields":{"f":` + field + "}}")
	}
	stack := func(children ...string) string {
		return `{"type":"vstack","children":[` + strings.Join(children, ",") + "]}"
	}
	spacer := `{"type":"spacer"}`
	row := stack(spacer, spacer, spacer, spacer, spacer, spacer, spacer, spacer)
	reject(prefix + stack(row, row, row, row) + "}")
	reject(prefix + stack(stack(stack(stack(stack(stack(spacer)))))) + "}")
	reject(prefix + toggle + suffix + strings.Repeat(" ", MaxWidgetBytes))
	reject(prefix + toggle + suffix + "{}")
	reject(prefix + toggle + `,"large":{"type":"unknown"}` + suffix)
}

func TestWidgetActionsAreDeclaredBoundedAndRevisionChecked(t *testing.T) {
	w, err := ParseWidget([]byte(`{
		"format":"jaz-widget/2",
		"fields":{
			"count":{"kind":"counter","initial":2,"max":4,"step":2},
			"done":{"kind":"toggle","initial":0},
			"mode":{"kind":"cycle","initial":1,"choices":["Light","Dark"]},
			"hidden":{"kind":"counter","initial":0,"max":1}
		},
		"small":{"type":"list","children":[
			{"type":"button","text":"Add","field":"count","action":"increment"},
			{"type":"checkbox","text":"Done","field":"done"}
		]},
		"large":{"type":"hstack","children":[
			{"type":"button","text":"Remove","field":"count","action":"decrement"},
			{"type":"button","text":"Next","field":"mode","action":"cycle"}
		]}
	}`), []string{CapStoragePersonal}, nil)
	if err != nil {
		t.Fatal(err)
	}
	s := WidgetSnapshot{Widget: w}
	if err := s.LoadState(`{"count":99,"old":23,"done":1}`, 7); err != nil {
		t.Fatal(err)
	}
	if len(s.State) != 4 || s.State["count"] != 2 || s.State["done"] != 1 {
		t.Fatalf("projection: %v", s.State)
	}
	for _, a := range []WidgetAction{{7, "increment", "hidden"}, {7, "toggle", "count"}, {6, "increment", "count"}, {7, "increment", "old"}} {
		if _, err := s.Apply(a); err == nil {
			t.Fatalf("accepted %+v", a)
		}
	}
	for _, tt := range []struct {
		kind, field string
		want        int
	}{
		{"increment", "count", 4}, {"increment", "count", -1}, {"decrement", "count", 2}, {"decrement", "count", 0}, {"decrement", "count", -1},
		{"toggle", "done", 0}, {"toggle", "done", 1}, {"cycle", "mode", 0}, {"cycle", "mode", 1},
	} {
		a := WidgetAction{Revision: s.Revision, Kind: tt.kind, Field: tt.field}
		value, err := s.Apply(a)
		if tt.want < 0 {
			if err == nil {
				t.Fatalf("accepted out of bounds %+v", a)
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		if err := s.LoadState(value, s.Revision+1); err != nil || s.State[tt.field] != tt.want {
			t.Fatalf("%+v: %s %v", a, value, err)
		}
		if _, err := s.Apply(a); err == nil {
			t.Fatalf("replayed %+v", a)
		}
	}
	s.ReadOnly = true
	if _, err := s.Apply(WidgetAction{s.Revision, "toggle", "done"}); err == nil {
		t.Fatal("read-only mutation")
	}
}

func TestWidgetStateRejectsAmbiguousValues(t *testing.T) {
	if err := ValidateWidgetState(`{"privacysensitive":1}`); err != nil {
		t.Fatal(err)
	}
	var keys []string
	for i := range 17 {
		keys = append(keys, fmt.Sprintf(`"n%d":0`, i))
	}
	for _, input := range []string{"{" + strings.Join(keys, ",") + "}", `{"a":null}`, `{"a":1,"a":2}`, `{"n":-1}`, `{"n":1000000}`, `{"shared.key":1}`, `{"privacySensitive":1}`, `{"n":"1"}`, `{"n":1.5}`, `null`, `[]`} {
		if err := ValidateWidgetState(input); err == nil {
			t.Errorf("accepted %q", input)
		}
	}
}
