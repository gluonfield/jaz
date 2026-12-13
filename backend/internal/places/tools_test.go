package places

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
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

func photon(t *testing.T, known map[string]string) (*http.Client, *[]string) {
	t.Helper()
	var queries []string
	client := &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		query := r.URL.Query().Get("q")
		queries = append(queries, query)
		body := `{"features":[` + known[query] + `]}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	return client, &queries
}

func TestShowMapLocatesAddressesKeepsSourcedCoordinatesAndReportsMisses(t *testing.T) {
	geocoder, queries := photon(t, map[string]string{
		"Caravan, 1 Granary Square, London N1C 4AA": `
			{"geometry":{"coordinates":[null,51]},"properties":{"name":"Caravan","city":"London"}},
			{"geometry":{"coordinates":[0,0]},"properties":{"name":"Caravan","city":"London"}},
			{"geometry":{"coordinates":[0,91]},"properties":{"name":"Caravan","city":"London"}}`,
		"1 Granary Square, London N1C 4AA": `{"type":"Feature","geometry":{"type":"Point","coordinates":[-0.1250,51.5357]},"properties":{"name":"Granary Square","city":"London","country":"United Kingdom"}}`,
		"1 Imaginary Lane": `
			{"geometry":{"coordinates":[1,50]},"properties":{"street":"Imaginary Lane","housenumber":"1"}},
			{"geometry":{"coordinates":[2,52]},"properties":{"street":"Imaginary Lane","housenumber":"1"}}`,
	})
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
			{"name":"Caravan","address":"1 Granary Square, London N1C 4AA","latitude":null,"longitude":null,"marker":" ☕️ ","rating":4.4,"reviews":3100},
			{"name":"Origin","latitude":51.5313,"longitude":-0.1233},
			{"name":"Nowhere Café","address":"1 Imaginary Lane","latitude":0,"longitude":0}
		]}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Caravan, 1 Granary Square, London N1C 4AA", "1 Granary Square, London N1C 4AA", "Nowhere Café, 1 Imaginary Lane", "1 Imaginary Lane"}
	if strings.Join(*queries, "|") != strings.Join(want, "|") {
		t.Fatalf("geocoder queries = %q, want %q", *queries, want)
	}
	if len(shown.events) != 1 || shown.events[0].Kind != sessionevents.PresentationMap {
		t.Fatalf("presented %+v", shown.events)
	}
	wire, _ := json.Marshal(shown.events[0].Map)
	if string(wire) != `{"title":"Coffee near King's Cross","places":[{"name":"Caravan","latitude":51.5357,"longitude":-0.125,"address":"1 Granary Square, London N1C 4AA","marker":"☕️","rating":4.4,"reviews":3100},{"name":"Origin","latitude":51.5313,"longitude":-0.1233}]}` {
		t.Fatalf("map = %s", wire)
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

func TestShowMapRejectsInputItCannotDraw(t *testing.T) {
	geocoder, _ := photon(t, nil)
	tools := &MCPTools{Presenter: &shownMaps{}, Client: geocoder}
	lat := 51.5
	far := 120.0
	for name, input := range map[string]sessionevents.PlaceMap{
		"no places":          {Title: "Map"},
		"half a coordinate":  {Title: "Map", Places: []sessionevents.Place{{Name: "A", Latitude: &lat}}},
		"latitude off earth": {Title: "Map", Places: []sessionevents.Place{{Name: "A", Latitude: &far, Longitude: &lat}}},
		"nothing found":      {Title: "Map", Places: []sessionevents.Place{{Name: "Nowhere", Address: "1 Imaginary Lane"}}},
	} {
		if _, _, err := tools.Show(context.Background(), &mcp.CallToolRequest{}, input); err == nil {
			t.Fatalf("%s: accepted", name)
		}
	}
}

func TestShowMapGeocodesAddressedZerosAndPreservesBothAxes(t *testing.T) {
	input := sessionevents.PlaceMap{Title: "Stops", Places: []sessionevents.Place{
		{Name: "Equator", Latitude: new(0.0), Longitude: new(30.0), Address: "Equator Road"},
		{Name: "Meridian", Latitude: new(51.5), Longitude: new(0.0), Address: "Greenwich"},
	}}
	known := map[string]string{}
	for n := 1; n <= 6; n++ {
		place := sessionevents.Place{Name: "Shop", Address: fmt.Sprintf("%d Market Street, Leeds", n), Latitude: new(0.0), Longitude: new(0.0)}
		input.Places = append(input.Places, place)
		known["Shop, "+place.Address] = fmt.Sprintf(`
			{"geometry":{"coordinates":[-1,52]},"properties":{"street":"Market Street","city":"Bristol","housenumber":"%[1]d"}},
			{"geometry":{"coordinates":[-1,54]},"properties":{"street":"Market Street","city":"Leeds"}},
			{"geometry":{"coordinates":[-1.5,53.8%[1]d]},"properties":{"street":"Market Street","city":"Leeds","housenumber":"%[1]d"}}`, n)
	}
	client, queries := photon(t, known)
	shown := &shownMaps{}
	tools := &MCPTools{Presenter: shown, Client: client}
	if _, _, err := tools.Show(t.Context(), &mcp.CallToolRequest{}, input); err != nil {
		t.Fatal(err)
	}
	pins := shown.events[0].Map.Places
	if len(pins) != 8 || len(*queries) != 6 || *pins[0].Latitude != 0 || *pins[0].Longitude != 30 || *pins[1].Latitude != 51.5 || *pins[1].Longitude != 0 {
		t.Fatalf("pins = %+v, queries = %q", pins, *queries)
	}
	for i, pin := range pins[2:] {
		if *pin.Longitude != -1.5 || *pin.Latitude != float64(5381+i)/100 {
			t.Errorf("pin %d = %v, %v", i, *pin.Latitude, *pin.Longitude)
		}
	}
}
