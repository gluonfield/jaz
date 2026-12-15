package places

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/protocol"
)

const maxPlaces = 25

func Resolve(ctx context.Context, client *http.Client, input protocol.PlaceMap) (*protocol.PlaceMap, []string, error) {
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return nil, nil, errors.New("title is required")
	}
	if len(input.Places) == 0 || len(input.Places) > maxPlaces {
		return nil, nil, fmt.Errorf("places must list 1 to %d places", maxPlaces)
	}
	places := slices.Clone(input.Places)
	for i := range places {
		if err := clean(&places[i]); err != nil {
			return nil, nil, fmt.Errorf("places[%d]: %w", i, err)
		}
	}

	lookupCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	shown := &protocol.PlaceMap{Title: title, Places: places[:0]}
	var located, missing []string
	var lookupErr error
	for _, place := range places {
		if place.Latitude == nil {
			var found *match
			if lookupErr == nil {
				found, lookupErr = locate(lookupCtx, client, place)
			}
			if found == nil {
				missing = append(missing, place.Name)
				continue
			}
			place.Latitude, place.Longitude = &found.latitude, &found.longitude
			located = append(located, fmt.Sprintf("%s at %.5f, %.5f (%s)", place.Name, found.latitude, found.longitude, found.label))
		}
		shown.Places = append(shown.Places, place)
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if len(shown.Places) == 0 {
		if lookupErr != nil {
			return nil, nil, fmt.Errorf("could not locate %s: %w; give coordinates from a source", strings.Join(missing, ", "), lookupErr)
		}
		return nil, nil, fmt.Errorf("could not locate %s; give full street addresses or coordinates from a source", strings.Join(missing, ", "))
	}
	var notices []string
	if len(located) > 0 {
		notices = append(notices, "Located from addresses: "+strings.Join(located, "; ")+". If one is wrong, call show_map again in the same turn with the same title and a fuller address or coordinates from a source to replace the map.")
	}
	if len(missing) > 0 {
		notices = append(notices, "Could not locate, left off the map: "+strings.Join(missing, ", ")+". Give a full street address or coordinates from a source to add them.")
	}
	if lookupErr != nil {
		notices = append(notices, "Photon lookup stopped: "+lookupErr.Error()+".")
	}
	return shown, notices, nil
}

func clean(p *protocol.Place) error {
	p.Name = strings.TrimSpace(p.Name)
	p.Address = strings.TrimSpace(p.Address)
	p.Marker = strings.TrimSpace(p.Marker)
	p.Note = strings.TrimSpace(p.Note)
	p.Price = strings.TrimSpace(p.Price)
	p.URL = strings.TrimSpace(p.URL)
	if p.Name == "" {
		return errors.New("name is required")
	}
	if (p.Latitude == nil) != (p.Longitude == nil) {
		return errors.New("latitude and longitude go together")
	}
	if p.Latitude != nil {
		if !validCoordinates(*p.Latitude, *p.Longitude) {
			return errors.New("coordinates are out of range")
		}
		if p.Address != "" && *p.Latitude == 0 && *p.Longitude == 0 {
			p.Latitude, p.Longitude = nil, nil
		}
	}
	if p.Rating < 0 || p.Rating > 5 || p.Reviews < 0 {
		return errors.New("rating must be 0 to 5 and reviews not negative")
	}
	if u, err := url.Parse(p.URL); p.URL != "" && (err != nil || u.Scheme != "https" && u.Scheme != "http" || u.Host == "") {
		return errors.New("url must be an http or https address")
	}
	return nil
}

func validCoordinates(latitude, longitude float64) bool {
	return latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180
}
