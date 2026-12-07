package sessionevents

import "github.com/gluonfield/jaz/protocol"

type (
	PresentationKind  = protocol.PresentationKind
	PresentationEvent = protocol.PresentationEvent
	PlaceMap          = protocol.PlaceMap
	Place             = protocol.Place
	PluginView        = protocol.PluginView
)

const (
	PresentationArtifact   = protocol.PresentationArtifact
	PresentationPluginView = protocol.PresentationPluginView
	PresentationCanvas     = protocol.PresentationCanvas
	PresentationMap        = protocol.PresentationMap
)

func LatestPluginViews(events []Event) []PluginView {
	views := []PluginView{}
	seen := map[string]bool{}
	for i := len(events) - 1; i >= 0; i-- {
		presentation := events[i].Artifact
		if presentation == nil || presentation.Kind != PresentationPluginView || presentation.View == nil {
			continue
		}
		view := *presentation.View
		key := view.Reference + "\x00" + view.File
		if view.File != "" && !seen[key] {
			views = append(views, view)
			seen[key] = true
		}
	}
	return views
}
