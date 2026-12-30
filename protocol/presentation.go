package protocol

import (
	"encoding/json"
	"errors"
)

type PresentationKind string

const (
	PresentationArtifact   PresentationKind = "artifact"
	PresentationApp        PresentationKind = "app"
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
	App       *ArtifactCard  `json:"app,omitempty"`
}

type ArtifactCard struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Kind      string `json:"kind"`
	InLibrary bool   `json:"in_library"`
}

func (a ArtifactCard) ProjectionKey() string {
	return "artifact-app:" + a.ID
}

// PlaceMap accepts a nullable pair for lookups. Presented pins have both coordinates.
type PlaceMap struct {
	Title  string  `json:"title"`
	Places []Place `json:"places"`
}

type Place struct {
	Name      string   `json:"name"`
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
	Address   string   `json:"address,omitempty"`
	Marker    string   `json:"marker,omitempty"`
	Note      string   `json:"note,omitempty"`
	Rating    float64  `json:"rating,omitempty"`
	Reviews   int      `json:"reviews,omitempty"`
	Price     string   `json:"price,omitempty"`
	URL       string   `json:"url,omitempty"`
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
	artifact, view, placeMap, app := p.Artifact, p.View, p.Map, p.App
	p.Artifact, p.View, p.Map, p.App = nil, nil, nil, nil
	switch p.Kind {
	case PresentationArtifact:
		p.Artifact = artifact
	case PresentationApp:
		p.App = app
	case PresentationPluginView:
		p.View = view
	case PresentationMap:
		p.Map = placeMap
	}
	if !p.Valid() {
		return errors.New("invalid presentation payload")
	}
	return nil
}

func (p *PresentationEvent) Valid() bool {
	if p == nil {
		return false
	}
	switch p.Kind {
	case PresentationCanvas:
		return p.Artifact == nil && p.View == nil && p.Map == nil && p.App == nil
	case PresentationArtifact:
		return p.View == nil && p.Map == nil && p.App == nil &&
			p.Artifact != nil && p.Artifact.Title != "" && p.Artifact.WidgetCode != ""
	case PresentationApp:
		return p.Artifact == nil && p.View == nil && p.Map == nil &&
			p.App != nil && p.App.ID != "" && p.App.Title != "" && (p.App.Kind == "artifact" || p.App.Kind == "document")
	case PresentationPluginView:
		return p.Artifact == nil && p.Map == nil && p.App == nil &&
			p.View != nil && p.View.Title != "" && p.View.WidgetCode != "" && p.View.File != ""
	case PresentationMap:
		return p.Artifact == nil && p.View == nil && p.App == nil &&
			p.Map != nil && len(p.Map.Places) > 0
	}
	return false
}
