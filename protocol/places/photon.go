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
	queries := []string{place.Name}
	if place.Address != "" {
		queries = []string{place.Name + ", " + place.Address, place.Address}
	}
	for _, query := range queries {
		features, err := geocode(ctx, client, query)
		if err != nil {
			return nil, err
		}
		// A tie is evidence of ambiguity. A less specific query cannot resolve it.
		if best, score := bestMatch(place, features); score > 0 {
			return best, nil
		}
	}
	return nil, nil
}

func geocode(ctx context.Context, client *http.Client, query string) ([]json.RawMessage, error) {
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
	var body struct{ Features []json.RawMessage }
	if err := json.NewDecoder(io.LimitReader(resp.Body, 128<<10)).Decode(&body); err != nil {
		return nil, errors.New("invalid Photon response")
	}
	return body.Features, nil
}

func bestMatch(place protocol.Place, features []json.RawMessage) (*match, int) {
	var best *match
	var score int
	for _, raw := range features {
		var f feature
		if err := json.Unmarshal(raw, &f); err != nil {
			continue
		}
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
	return best, score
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

	line := words(place.Address)
	has := func(part string) bool {
		return part != "" && strings.Contains(" "+line+" ", " "+part+" ")
	}
	street := words(a.Street)
	if street == "" && a.Name != a.City && a.Name != a.Country && a.Name != a.State {
		street = words(a.Name)
	}
	if !has(street) {
		return 0
	}
	number := words(a.HouseNumber)
	if number != "" && !has(number+" "+street) && !has(street+" "+number) {
		return 0
	}
	city, postcode := has(words(a.City)), has(words(a.Postcode))
	if !city && !postcode && line != street && line != number+" "+street && line != street+" "+number {
		return 0
	}
	score := 1
	for _, matched := range []bool{named, number != "", city, postcode, has(words(a.State)), has(words(a.Country)) || has(words(a.CountryCode))} {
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
