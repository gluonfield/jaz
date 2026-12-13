package protocol

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"
)

type replayTrace struct {
	Input       []Event           `json:"input"`
	Live        []json.RawMessage `json:"live"`
	Prefix      [][]string        `json:"prefix"`
	ResumeAfter int64             `json:"resume_after"`
	Pages       []replayPage      `json:"pages"`
	Projected   []json.RawMessage `json:"projected"`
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
			for i, raw := range trace.Input {
				event, applied := projector.Apply(raw)
				if !applied {
					t.Fatalf("unexpected duplicate source event %d", raw.Seq)
				}
				assertJSON(t, event.Wire(nil), trace.Live[i])
				if _, applied := projector.Apply(raw); raw.Seq != 0 && applied {
					t.Fatalf("replayed sequence %d was applied twice", raw.Seq)
				}
				if replay := reconnect.Annotate(raw); raw.Seq > trace.ResumeAfter {
					assertJSON(t, replay.Wire(nil), trace.Live[i])
				}
				got := visibleText(projector.Events())
				if !slices.Equal(got, trace.Prefix[i]) {
					t.Fatalf("prefix %d: got %q, want %q", i+1, got, trace.Prefix[i])
				}
			}
			for _, page := range trace.Pages {
				checkReplayPage(t, trace.Input[:page.Through], page)
			}
			if trace.Projected != nil {
				assertProjectedJSON(t, projector.Events(), trace.Projected)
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
	var seed Annotator
	if cursor.OldestSeq > 0 {
		for _, event := range journal {
			if event.Seq >= cursor.OldestSeq {
				break
			}
			seed.Annotate(event)
		}
	}
	assertProjectedJSON(t, seed.ProjectHistory(events, page.After == nil && page.Before == 0 && !limited), page.Want.Events)
}

func assertProjectedJSON(t *testing.T, events []Event, want []json.RawMessage) {
	t.Helper()
	if len(events) != len(want) {
		t.Fatalf("got %d events, want %d", len(events), len(want))
	}
	for i, event := range events {
		assertJSON(t, event.Wire(nil), want[i])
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

func TestProjectorDeduplicatesDurableSequencesPerSession(t *testing.T) {
	projector := NewProjector()
	for _, event := range []Event{
		{SessionID: "first", Seq: 1, Type: TypeRoomMessage},
		{SessionID: "another", Seq: 1, Type: TypeRoomMessage},
		{SessionID: "first", Type: TypeRoomMessage},
		{SessionID: "first", Type: TypeRoomMessage},
	} {
		if _, applied := projector.Apply(event); !applied {
			t.Fatalf("distinct event was discarded: %+v", event)
		}
	}
	if _, applied := projector.Apply(Event{SessionID: "first", Seq: 1, Type: TypeRoomMessage}); applied {
		t.Fatal("repeated durable event was applied")
	}
	if got := len(projector.Events()); got != 4 {
		t.Fatalf("projected %d events, want 4", got)
	}
}

func TestItemCorrectionIsScopedToItsAgentAndTurn(t *testing.T) {
	item := func(turn, agent, text string, op ProjectionOp) Event {
		event := Event{
			Type: TypeACPMessage, SessionID: "thread", Content: text, ProjectionOp: op,
			ACP: &ACPEvent{ID: "thread", Agent: agent, TextRunID: "same:id"},
		}
		event.ProjectionKey = event.TextRunKey(turn)
		return event
	}
	events := []Event{
		item("first", "one", "first answer", ProjectionAppend),
		item("second", "one", "draft", ProjectionAppend),
		item("second", "two", "other agent", ProjectionAppend),
		item("second", "one", "corrected", ProjectionReplace),
		item("second", "one", " answer", ProjectionAppend),
	}
	for i := range events {
		events[i].Seq = int64(i + 1)
		events[i].At = time.Unix(events[i].Seq, 0)
	}
	got := CompactTranscript(events)
	if len(got) != 3 || got[0].Content != "first answer" || got[1].Content != "corrected answer" || got[2].Content != "other agent" {
		t.Fatalf("crossed a turn or agent boundary: %+v", got)
	}
	if got[1].FirstSeq != 2 || got[1].Seq != 5 || got[1].At != events[1].At || !reflect.DeepEqual(CompactTranscript(got), got) {
		t.Fatalf("lost the display position or replay cursor: %+v", got)
	}
}
