package protocol

import (
	"encoding/json"
	"errors"
)

type PresentationKind string

const (
	PresentationArtifact   PresentationKind = "artifact"
	PresentationPluginView PresentationKind = "plugin-view"
	PresentationCanvas     PresentationKind = "canvas"
	PresentationMap        PresentationKind = "map"
)

type PresentationEvent struct {
	Kind PresentationKind `json:"kind"`
	// Presented records host acceptance for the user's chat, not a client render acknowledgement.
	Presented bool           `json:"presented,omitempty"`
	Artifact  *ArtifactEvent `json:"artifact,omitempty"`
	View      *PluginView    `json:"view,omitempty"`
	Map       *PlaceMap      `json:"map,omitempty"`
}

// PlaceMap accepts a nullable pair for lookups. Presented pins have both coordinates.
type PlaceMap struct {
	Title  string  `json:"title" jsonschema:"Short map title, for example Coffee near King's Cross."`
	Places []Place `json:"places" jsonschema:"The places to pin in order, at most 25."`
}

type Place struct {
	Name      string   `json:"name" jsonschema:"The place's own name."`
	Latitude  *float64 `json:"latitude,omitempty" jsonschema:"Sourced latitude in decimal degrees, paired with longitude."`
	Longitude *float64 `json:"longitude,omitempty" jsonschema:"Sourced longitude in decimal degrees, paired with latitude."`
	Address   string   `json:"address,omitempty" jsonschema:"Full street address with city and country."`
	Marker    string   `json:"marker,omitempty" jsonschema:"One character shown on the pin and card: a digit, letter or emoji. Left out, places are numbered in order."`
	Note      string   `json:"note,omitempty" jsonschema:"One short line on why it is on the map."`
	Rating    float64  `json:"rating,omitempty" jsonschema:"Rating out of 5, from a source."`
	Reviews   int      `json:"reviews,omitempty" jsonschema:"Number of reviews behind the rating."`
	Price     string   `json:"price,omitempty" jsonschema:"Price level as shown locally, for example ££ or $$."`
}

type PluginView struct {
	Reference  string `json:"reference,omitempty"`
	Title      string `json:"title"`
	WidgetCode string `json:"widget_code"`
	File       string `json:"file"`
}

func (p *PresentationEvent) UnmarshalJSON(data []byte) error {
	type current PresentationEvent
	if err := json.Unmarshal(data, (*current)(p)); err != nil {
		return err
	}
	if p.Kind == "" {
		var old struct {
			ArtifactEvent
			File string `json:"file"`
		}
		if err := json.Unmarshal(data, &old); err != nil {
			return err
		}
		switch {
		case old.ArtifactType == "canvas":
			p.Kind = PresentationCanvas
		case old.File != "":
			p.Kind = PresentationPluginView
			p.View = &PluginView{Title: old.Title, WidgetCode: old.WidgetCode, File: old.File}
		default:
			p.Kind = PresentationArtifact
			p.Artifact = &old.ArtifactEvent
		}
	}
	// A presentation keeps only the payload its kind names.
	artifact, view, placeMap := p.Artifact, p.View, p.Map
	p.Artifact, p.View, p.Map = nil, nil, nil
	switch p.Kind {
	case PresentationCanvas:
		return nil
	case PresentationArtifact:
		if artifact != nil && artifact.Title != "" && artifact.WidgetCode != "" {
			p.Artifact = artifact
			return nil
		}
	case PresentationPluginView:
		if view != nil && view.Title != "" && view.WidgetCode != "" && view.File != "" {
			p.View = view
			return nil
		}
	case PresentationMap:
		if placeMap != nil && len(placeMap.Places) > 0 {
			p.Map = placeMap
			return nil
		}
	}
	return errors.New("invalid presentation payload")
}
