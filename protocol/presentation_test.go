package protocol

import (
	"encoding/json"
	"reflect"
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
	wire, err := json.Marshal(event)
	if err != nil {
		t.Fatal(err)
	}
	var replayed PresentationEvent
	if err := json.Unmarshal(wire, &replayed); err != nil {
		t.Fatal(err)
	}
	want := []Place{{Name: "Missing"}, {Name: "Unknown"}, {Name: "Origin", Latitude: new(0.0), Longitude: new(0.0)}}
	if !reflect.DeepEqual(replayed.Map.Places, want) {
		t.Fatalf("replayed pins = %s", wire)
	}
}
