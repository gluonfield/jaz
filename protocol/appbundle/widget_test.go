package appbundle

import (
	"errors"
	"strings"
	"testing"
)

func TestPackWidgetBounds(t *testing.T) {
	const base = `{"format":"jaz-widget/1","unit":"min","value":15,"goal":45`
	m := Manifest{Format: Format, Kind: KindArtifact, Title: "Reading", Entry: "index.html"}
	files := map[string][]byte{"index.html": []byte("<h1>Reading</h1>")}
	for _, suffix := range []string{
		`,"step":5}`, `,"tool":"sync"}`, `,"script":"run"}`, `,"history":[1]}`,
		`,"rows":[{"label":"Date","value":"a\nb"}]}`, `,"step":-1}`, `} {}`, "}" + strings.Repeat(" ", 4096),
	} {
		files[WidgetPath] = []byte(base + suffix)
		if _, err := PackFiles(m, files); !errors.Is(err, ErrInvalidManifest) {
			t.Fatalf("accepted %.50q: %v", suffix, err)
		}
	}
	m.Capabilities = []string{CapToolsCall, CapStoragePersonal}
	files[WidgetPath] = []byte(base + `,"step":5,"tool":"sync"}`)
	if _, err := PackFiles(m, files); !errors.Is(err, ErrInvalidManifest) {
		t.Fatalf("accepted unlisted tool: %v", err)
	}
	m.AllowedTools = []string{"sync"}
	if _, err := PackFiles(m, files); err != nil {
		t.Fatal(err)
	}
}
