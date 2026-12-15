package places

import (
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type shownMaps struct {
	events []*sessionevents.PresentationEvent
}

func (s *shownMaps) PresentMCP(_ string, presentation *sessionevents.PresentationEvent) (*mcp.CallToolResult, any, error) {
	s.events = append(s.events, presentation)
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: "shown"}}}, nil, nil
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestShowMapLocatesAddressesKeepsSourcedCoordinatesAndReportsMisses(t *testing.T) {
	known := map[string]string{
		"Caravan, 1 Granary Square, London N1C 4AA": `
			{"geometry":{"coordinates":[null,51]},"properties":{"name":"Caravan","city":"London"}},
			{"geometry":{"coordinates":[0,0]},"properties":{"name":"Caravan","city":"London"}},
			{"geometry":{"coordinates":[0,91]},"properties":{"name":"Caravan","city":"London"}}`,
		"1 Granary Square, London N1C 4AA": `{"type":"Feature","geometry":{"type":"Point","coordinates":[-0.1250,51.5357]},"properties":{"name":"Granary Square","city":"London","country":"United Kingdom"}}`,
		"1 Imaginary Lane": `
			{"geometry":{"coordinates":[1,50]},"properties":{"street":"Imaginary Lane","housenumber":"1"}},
			{"geometry":{"coordinates":[2,52]},"properties":{"street":"Imaginary Lane","housenumber":"1"}}`,
	}
	var queries []string
	geocoder := &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		query := r.URL.Query().Get("q")
		queries = append(queries, query)
		body := `{"features":[` + known[query] + `]}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	shown := &shownMaps{}
	tools := &MCPTools{Presenter: shown, Client: geocoder}
	server := mcp.NewServer(&mcp.Implementation{Name: "maps"}, nil)
	tools.AddTo(server)
	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	session, err := server.Connect(t.Context(), serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	client, err := mcp.NewClient(&mcp.Implementation{Name: "test"}, nil).Connect(t.Context(), clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	result, err := client.CallTool(t.Context(), &mcp.CallToolParams{
		Name: "show_map",
		Arguments: json.RawMessage(`{"title":" Coffee near King's Cross ","places":[
			{"name":"Caravan","address":"1 Granary Square, London N1C 4AA","latitude":null,"longitude":null,"marker":" ☕️ ","rating":4.4,"reviews":3100,"url":" https://caravanrestaurants.co.uk/kings-cross "},
			{"name":"Origin","latitude":51.5313,"longitude":-0.1233},
			{"name":"Nowhere Café","address":"1 Imaginary Lane","latitude":0,"longitude":0}
		]}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Caravan, 1 Granary Square, London N1C 4AA", "1 Granary Square, London N1C 4AA", "Nowhere Café, 1 Imaginary Lane", "1 Imaginary Lane"}
	if !slices.Equal(queries, want) {
		t.Fatalf("geocoder queries = %q, want %q", queries, want)
	}
	if len(shown.events) != 1 || shown.events[0].Kind != sessionevents.PresentationMap {
		t.Fatalf("presented %+v", shown.events)
	}
	expected := &sessionevents.PlaceMap{Title: "Coffee near King's Cross", Places: []sessionevents.Place{
		{Name: "Caravan", Latitude: new(51.5357), Longitude: new(-0.125), Address: "1 Granary Square, London N1C 4AA", Marker: "☕️", Rating: 4.4, Reviews: 3100, URL: "https://caravanrestaurants.co.uk/kings-cross"},
		{Name: "Origin", Latitude: new(51.5313), Longitude: new(-0.1233)},
	}}
	if !reflect.DeepEqual(shown.events[0].Map, expected) {
		t.Fatalf("map = %+v", shown.events[0].Map)
	}
	var text []string
	for _, content := range result.Content {
		text = append(text, content.(*mcp.TextContent).Text)
	}
	report := strings.Join(text, "\n")
	if !strings.Contains(report, "Caravan at 51.53570, -0.12500 (Granary Square, London, United Kingdom)") || !strings.Contains(report, "Could not locate, left off the map: Nowhere Café") {
		t.Fatalf("result = %s", report)
	}
}
