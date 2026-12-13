package protocol

import (
	"encoding/json"
	"testing"
)

func TestMapReplayDoesNotInventZeroCoordinates(t *testing.T) {
	var event PresentationEvent
	err := json.Unmarshal([]byte(`{"kind":"map","map":{"title":"Stops","places":[
		{"name":"Missing"},
		{"name":"Unknown","latitude":null,"longitude":null},
		{"name":"Origin","latitude":0,"longitude":0}
	]}}`), &event)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := json.Marshal(event.Map.Places)
	if err != nil {
		t.Fatal(err)
	}
	if string(wire) != `[{"name":"Missing"},{"name":"Unknown"},{"name":"Origin","latitude":0,"longitude":0}]` {
		t.Fatalf("replayed pins = %s", wire)
	}
}
