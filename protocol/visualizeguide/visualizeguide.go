// Package visualizeguide renders the inline-artifact design guidance, scoped to
// the modules a request needs. The full guide is ~90 KB; returning all of it
// overflows the agent's tool-result cap, so callers pass only the modules in
// play (e.g. "chart") and get the design-system core plus those sections.
package visualizeguide

import (
	_ "embed"
	"strings"
	"text/template"
)

//go:embed visualizeguide.tmpl
var guideTemplate string

//go:embed widgetkit.md
var widgetKitGuide string

var tmpl = template.Must(template.New("visualizeguide").Parse(guideTemplate))

type guideSections struct {
	UIComponents bool
	ColorPalette bool
	SVGSetup     bool
	DiagramTypes bool
	Charts       bool
	GeoMaps      bool
	Art          bool
	Elicitation  bool
	Mobile       bool
}

// Render returns the design-system core and the sections selected by the requested modules.
func Render(modules []string, platform string) string {
	var d guideSections
	var native bool
	for _, module := range modules {
		switch strings.ToLower(strings.TrimSpace(module)) {
		case "widgetkit":
			native = true
		case "diagram":
			d.ColorPalette, d.SVGSetup, d.DiagramTypes = true, true, true
		case "mockup", "interactive":
			d.UIComponents, d.ColorPalette = true, true
		case "chart", "data_viz":
			d.UIComponents, d.ColorPalette, d.Charts, d.GeoMaps = true, true, true, true
		case "art":
			d.SVGSetup, d.Art = true, true
		case "elicitation":
			d.Elicitation = true
		}
	}
	var out strings.Builder
	if native {
		if d == (guideSections{}) {
			return widgetKitGuide
		}
		out.WriteString(widgetKitGuide)
		out.WriteByte('\n')
	}
	d.Mobile = strings.EqualFold(strings.TrimSpace(platform), "mobile")
	if err := tmpl.Execute(&out, d); err != nil {
		panic(err)
	}
	return strings.TrimRight(out.String(), "\n") + "\n"
}
