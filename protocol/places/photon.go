package places

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"unicode"

	"github.com/gluonfield/jaz/protocol"
)

const photonEndpoint = "https://photon.komoot.io/api/"
const browserUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

type match struct {
	latitude, longitude float64
	label               string
}

type feature struct {
	Geometry struct {
		Type        string
		Coordinates []*float64
	}
	Properties address
}

type address struct {
	Name, HouseNumber, Street, City, Postcode, State, Country, CountryCode string
}

func locate(ctx context.Context, client *http.Client, place protocol.Place) (*match, error) {
	if place.Address == "" {
		return geocode(ctx, client, place, place.Name)
	}
	match, err := geocode(ctx, client, place, place.Name+", "+place.Address)
	if err != nil || match != nil {
		return match, err
	}
	return geocode(ctx, client, place, place.Address)
}

func geocode(ctx context.Context, client *http.Client, place protocol.Place, query string) (*match, error) {
	params := url.Values{"q": {query}, "limit": {"5"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, photonEndpoint+"?"+params.Encode(), nil)
	if err != nil {
		return nil, errors.New("could not build Photon request")
	}
	req.Header.Set("User-Agent", browserUserAgent)
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("Photon request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Photon returned HTTP %d", resp.StatusCode)
	}
	var body struct{ Features []feature }
	if err := json.NewDecoder(io.LimitReader(resp.Body, 128<<10)).Decode(&body); err != nil {
		return nil, errors.New("invalid Photon response")
	}
	return bestMatch(place, body.Features), nil
}

func bestMatch(place protocol.Place, features []feature) *match {
	var best *match
	var score int
	for _, f := range features {
		coords := f.Geometry.Coordinates
		if f.Geometry.Type != "" && f.Geometry.Type != "Point" || len(coords) != 2 || coords[0] == nil || coords[1] == nil {
			continue
		}
		lon, lat := *coords[0], *coords[1]
		if !validCoordinates(lat, lon) || lat == 0 && lon == 0 {
			continue
		}
		rank := f.Properties.score(place)
		if rank > score {
			best = &match{latitude: lat, longitude: lon, label: f.Properties.label()}
			score = rank
		} else if rank == score && best != nil && (lon != best.longitude || lat != best.latitude) {
			best = nil
		}
	}
	return best
}

func words(s string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(s), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r)
	}), " ")
}

func (a address) score(place protocol.Place) int {
	named := a.Name != "" && words(a.Name) == words(place.Name)
	if place.Address == "" {
		if named {
			return 1
		}
		return 0
	}
	line := " " + words(place.Address) + " "
	has := func(part string) bool {
		return part != "" && strings.Contains(line, " "+words(part)+" ")
	}
	city, postcode := has(a.City), has(a.Postcode)
	if a.City != "" && strings.Contains(place.Address, ",") && !city && !postcode {
		return 0
	}
	if a.HouseNumber != "" && !has(a.HouseNumber) {
		return 0
	}
	street := has(a.Street)
	if a.Street == "" {
		street = has(a.Name) && a.Name != a.City && a.Name != a.Country
	}
	if !street && !(named && a.Street == "" && (city || postcode)) {
		return 0
	}
	score := 0
	for _, matched := range []bool{named, street, a.HouseNumber != "", city, postcode, has(a.State), has(a.Country) || has(a.CountryCode)} {
		if matched {
			score++
		}
	}
	return score
}

func (a address) label() string {
	var parts []string
	for _, part := range []string{a.Name, strings.TrimSpace(a.HouseNumber + " " + a.Street), a.City, a.Country} {
		if part != "" {
			parts = append(parts, part)
		}
	}
	return strings.Join(parts, ", ")
}
