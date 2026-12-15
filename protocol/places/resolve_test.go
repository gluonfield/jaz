package places_test

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/places"
)

type photon struct {
	answers map[string]string
	queries []string
}

func (p *photon) RoundTrip(r *http.Request) (*http.Response, error) {
	query := r.URL.Query().Get("q")
	p.queries = append(p.queries, query)
	body := `{"features":[` + p.answers[query] + `]}`
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestResolveRejectsInputItCannotDraw(t *testing.T) {
	client := &http.Client{Transport: &photon{}}
	for name, input := range map[string]protocol.PlaceMap{
		"no places":          {Title: "Map"},
		"half a coordinate":  {Title: "Map", Places: []protocol.Place{{Name: "A", Latitude: new(51.5)}}},
		"latitude off earth": {Title: "Map", Places: []protocol.Place{{Name: "A", Latitude: new(120.0), Longitude: new(51.5)}}},
		"nothing found":      {Title: "Map", Places: []protocol.Place{{Name: "Nowhere", Address: "1 Imaginary Lane"}}},
		"script link":        {Title: "Map", Places: []protocol.Place{{Name: "A", Latitude: new(51.5), Longitude: new(0.1), URL: "javascript:alert(1)"}}},
		"link without host":  {Title: "Map", Places: []protocol.Place{{Name: "A", Latitude: new(51.5), Longitude: new(0.1), URL: "https:///menu"}}},
	} {
		if _, _, err := places.Resolve(t.Context(), client, input); err == nil {
			t.Fatalf("%s: accepted", name)
		}
	}
}

func TestResolveGeocodesAddressedZerosAndPreservesBothAxes(t *testing.T) {
	input := protocol.PlaceMap{Title: "Stops", Places: []protocol.Place{
		{Name: "Equator", Latitude: new(0.0), Longitude: new(30.0), Address: "Equator Road"},
		{Name: "Meridian", Latitude: new(51.5), Longitude: new(0.0), Address: "Greenwich"},
	}}
	known := map[string]string{}
	for n := 1; n <= 6; n++ {
		place := protocol.Place{Name: "Shop", Address: fmt.Sprintf("%d Market Street, Leeds", n), Latitude: new(0.0), Longitude: new(0.0)}
		input.Places = append(input.Places, place)
		known["Shop, "+place.Address] = fmt.Sprintf(`
			{"geometry":{"coordinates":[-1,52]},"properties":{"street":"Market Street","city":"Bristol","housenumber":"%[1]d"}},
			{"geometry":{"coordinates":[-1,54]},"properties":{"street":"Market Street","city":"Leeds"}},
			{"geometry":{"coordinates":[-1.5,53.8%[1]d]},"properties":{"street":"Market Street","city":"Leeds","housenumber":"%[1]d"}}`, n)
	}
	transport := &photon{answers: known}
	shown, _, err := places.Resolve(t.Context(), &http.Client{Transport: transport}, input)
	if err != nil {
		t.Fatal(err)
	}
	pins := shown.Places
	if len(pins) != 8 || len(transport.queries) != 6 || *pins[0].Latitude != 0 || *pins[0].Longitude != 30 || *pins[1].Latitude != 51.5 || *pins[1].Longitude != 0 {
		t.Fatalf("pins = %+v, queries = %q", pins, transport.queries)
	}
	for i, pin := range pins[2:] {
		if *pin.Longitude != -1.5 || *pin.Latitude != float64(5381+i)/100 {
			t.Errorf("pin %d = %v, %v", i, *pin.Latitude, *pin.Longitude)
		}
	}
}

func TestResolveRejectsAmbiguousAndConflictingMatchesWithoutLosingOtherPins(t *testing.T) {
	input := protocol.PlaceMap{Title: "Cafés", Places: []protocol.Place{
		{Name: "Branches", Address: "12 High Street, York"},
		{Name: "Wrong city", Address: "12 High Street York"},
		{Name: "Wrong building", Address: "Unit 4, 12 High Street, York"},
		{Name: "Correct", Address: "12 Bridge Road, York"},
	}}
	transport := &photon{answers: map[string]string{
		"Branches, 12 High Street, York": `
			{"geometry":{"coordinates":[-1,54]},"properties":{"name":"Branches","street":"High Street","housenumber":"12","city":"York"}},
			{"geometry":{"coordinates":[-2,54]},"properties":{"name":"Branches","street":"High Street","housenumber":"12","city":"York"}}`,
		"12 High Street, York":                         `{"geometry":{"coordinates":[-3,54]},"properties":{"street":"High Street","city":"York"}}`,
		"Wrong city, 12 High Street York":              `{"geometry":{"coordinates":[-1,52]},"properties":{"street":"High Street","housenumber":"12","city":"Leeds"}}`,
		"Wrong building, Unit 4, 12 High Street, York": `{"geometry":{"coordinates":[-1,54]},"properties":{"street":"High Street","housenumber":"4","city":"York"}}`,
		"Correct, 12 Bridge Road, York": `
			{"geometry":{"type":"LineString","coordinates":[[1,2],[3,4]]}},
			{"geometry":{"coordinates":["",52]},"properties":{"street":"Bridge Road","city":"York"}},
			{"geometry":{"coordinates":[0,54]},"properties":{"street":"Bridge Road","housenumber":"12","city":"York"}}`,
	}}
	shown, _, err := places.Resolve(t.Context(), &http.Client{Transport: transport}, input)
	if err != nil {
		t.Fatal(err)
	}
	if len(shown.Places) != 1 || shown.Places[0].Name != "Correct" || *shown.Places[0].Longitude != 0 || *shown.Places[0].Latitude != 54 {
		t.Fatalf("shown = %+v", shown.Places)
	}
}
