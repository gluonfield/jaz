package pluginsearch

import (
	"fmt"
	"testing"
)

func TestExactNameBeatsDescriptionAndLimit(t *testing.T) {
	var entries []Entry
	for i := range 25 {
		entries = append(entries, Entry{Result: Result{ID: fmt.Sprintf("notes-%d", i), Name: "Notes", Description: "Import Google Drive files", Installed: true}})
	}
	entries = append(entries, Entry{Result: Result{ID: "google_drive", Name: "Google Drive"}, CanConnect: true})
	hits := Search("Google Drive plugin", entries).Plugins
	if len(hits) != 20 || hits[0].ConnectLink != "jaz://plugin/google_drive/connect" {
		t.Fatalf("exact match lost: %v", hits)
	}
	if hits := Search("google-drive unrelated", entries).Plugins; hits == nil || len(hits) != 0 {
		t.Fatalf("unexpected matches: %v", hits)
	}
}
