package protocol

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
)

type replayTrace struct {
	Input       []Event           `json:"input"`
	Live        []json.RawMessage `json:"live"`
	Prefix      [][]string        `json:"prefix"`
	ResumeAfter int64             `json:"resume_after"`
	Pages       []replayPage      `json:"pages"`
}

type replayPage struct {
	Through int    `json:"through"`
	After   *int64 `json:"after"`
	Before  int64  `json:"before"`
	Limit   int    `json:"limit"`
	Want    struct {
		Session json.RawMessage   `json:"session"`
		Events  []json.RawMessage `json:"events"`
		HistoryCursor
		HistoryValidators
	} `json:"want"`
}

func TestGoldenReplay(t *testing.T) {
	paths, err := filepath.Glob("testdata/*.json")
	if err != nil || len(paths) == 0 {
		t.Fatalf("replay traces: %v, %v", paths, err)
	}
	for _, path := range paths {
		t.Run(filepath.Base(path), func(t *testing.T) {
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var trace replayTrace
			if err := json.Unmarshal(data, &trace); err != nil {
				t.Fatal(err)
			}
			projector := NewProjector()
			var reconnect Annotator
			journal := make([]Event, 0, len(trace.Input))
			for i, raw := range trace.Input {
				event := projector.Apply(raw)
				journal = append(journal, event)
				assertJSON(t, event.Wire(nil), trace.Live[i])
				if replay := reconnect.Annotate(raw); raw.Seq > trace.ResumeAfter {
					assertJSON(t, replay.Wire(nil), trace.Live[i])
				}
				got := visibleText(projector.Events())
				if !slices.Equal(got, trace.Prefix[i]) {
					t.Fatalf("prefix %d: got %q, want %q", i+1, got, trace.Prefix[i])
				}
			}
			for _, page := range trace.Pages {
				checkReplayPage(t, journal[:page.Through], page)
			}
		})
	}
}

func checkReplayPage(t *testing.T, journal []Event, page replayPage) {
	t.Helper()
	var events []Event
	for _, event := range journal {
		if (page.After == nil || event.Seq > *page.After) && (page.Before == 0 || event.Seq < page.Before) {
			events = append(events, event)
		}
	}
	limited := len(events) > page.Limit
	if limited {
		if page.After != nil {
			events = events[:page.Limit]
		} else {
			events = events[len(events)-page.Limit:]
		}
	}
	seqs := make([]int64, len(events))
	for i, event := range events {
		seqs[i] = event.Seq
	}
	cursor := HistoryCursor{ServerHead: journal[len(journal)-1].Seq, HistoryRevision: 7}
	cursor = cursor.Window(seqs, page.Before, page.After, limited)
	if cursor != page.Want.HistoryCursor {
		t.Fatalf("history: got %+v, want %+v", cursor, page.Want.HistoryCursor)
	}
	var metadata bytes.Buffer
	if err := json.Compact(&metadata, page.Want.Session); err != nil {
		t.Fatal(err)
	}
	if validators := cursor.Validators(metadata.Bytes()); validators != page.Want.HistoryValidators {
		t.Fatalf("history at %d: got %+v, want %+v", cursor.ReplayCursor, validators, page.Want.HistoryValidators)
	}
	events = ProjectHistory(events, page.After == nil && page.Before == 0 && !limited)
	if len(events) != len(page.Want.Events) {
		t.Fatalf("history at %d: got %d events, want %d", cursor.ReplayCursor, len(events), len(page.Want.Events))
	}
	for i, event := range events {
		assertJSON(t, event.Wire(nil), page.Want.Events[i])
	}
}

func visibleText(events []Event) []string {
	var text []string
	for _, event := range events {
		switch {
		case event.RoomMessage != nil:
			text = append(text, event.RoomMessage.Text)
		case event.Voice != nil:
			text = append(text, event.Voice.Text)
		case isACPTextEvent(event):
			text = append(text, acpTextChunk(event))
		default:
			if content := event.Wire(nil).Content; content != "" {
				text = append(text, content)
			}
		}
	}
	return text
}

func assertJSON(t *testing.T, got any, want json.RawMessage) {
	t.Helper()
	b, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	var actual, expected any
	if err := json.Unmarshal(b, &actual); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(want, &expected); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(actual, expected) {
		t.Fatalf("wire: got %s, want %s", b, want)
	}
}
