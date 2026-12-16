package visualizeguide

import (
	"regexp"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/protocol/artifacthost"
)

func TestSectionOrdering(t *testing.T) {
	// art and elicitation must exclude the color palette.
	for _, module := range []string{"art", "elicitation"} {
		if strings.Contains(Render([]string{module}, ""), "## Color palette") {
			t.Fatalf("%s guide must not include the color palette", module)
		}
	}
	// diagram includes the color palette but not UI components.
	diagram := Render([]string{"diagram"}, "")
	if !strings.Contains(diagram, "## Color palette") || strings.Contains(diagram, "## UI components") {
		t.Fatal("diagram guide must include Color palette and exclude UI components")
	}
	// In chart/mockup output, UI components precedes Color palette.
	chart := Render([]string{"chart"}, "")
	if i, j := strings.Index(chart, "## UI components"), strings.Index(chart, "## Color palette"); i < 0 || j < 0 || i > j {
		t.Fatalf("UI components (%d) must precede Color palette (%d) in chart output", i, j)
	}
}

func TestRenderChartFiltersAndStaysClean(t *testing.T) {
	guide := Render([]string{"chart"}, "")

	for _, want := range []string{"## Core Design System", "## Color palette", "## UI components", "## Charts (Chart.js)", "## Geographic maps (D3 choropleth)"} {
		if !strings.Contains(guide, want) {
			t.Fatalf("chart guide missing %q", want)
		}
	}
	for _, skip := range []string{"## SVG setup", "## Diagram types", "## Art and illustration", "## Elicitation"} {
		if strings.Contains(guide, skip) {
			t.Fatalf("chart guide should exclude %q", skip)
		}
	}
	if len(guide) > 50_000 {
		t.Fatalf("chart guide = %d bytes, want under the tool-result budget", len(guide))
	}
	assertClean(t, guide)
}

func TestRenderEmptyIsCoreOnly(t *testing.T) {
	core := Render(nil, "")
	for _, want := range []string{"## Modules", "## Core Design System", "## When nothing fits"} {
		if !strings.Contains(core, want) {
			t.Fatalf("core guide must include always-on section %q", want)
		}
	}
	// Every module-contributed section — including the color palette — is gated off.
	for _, skip := range []string{"## UI components", "## Color palette", "## Charts (Chart.js)", "## Diagram types", "## Elicitation"} {
		if strings.Contains(core, skip) {
			t.Fatalf("core guide should exclude module section %q", skip)
		}
	}
	assertClean(t, core)
}

// assertClean guards the whitespace contract: no leaked template directives, no
// blank-line gaps left by gated-out sections, exactly one trailing newline.
func assertClean(t *testing.T, guide string) {
	t.Helper()
	if strings.Contains(guide, "{{") || strings.Contains(guide, "}}") {
		t.Fatal("guide leaked a template directive")
	}
	if strings.Contains(guide, "\n\n\n") {
		t.Fatal("guide has a triple newline (gated section left a gap)")
	}
	if !strings.HasSuffix(guide, "\n") || strings.HasSuffix(guide, "\n\n") {
		t.Fatal("guide must end with exactly one trailing newline")
	}
}

func TestGuideUsesMobileLayoutGuidance(t *testing.T) {
	desktop := Render([]string{"chart"}, "desktop")
	mobile := Render([]string{"chart"}, " Mobile ")
	if !strings.Contains(desktop, "The widget container is 680px wide.") {
		t.Fatalf("desktop guide missing 680px width:\n%s", desktop)
	}
	if strings.Contains(desktop, "Mobile column cap") {
		t.Fatalf("desktop guide must not include mobile column cap:\n%s", desktop)
	}
	for _, want := range []string{
		"The widget container is 380px wide.",
		"Mobile column cap",
		"never lay out more than TWO columns",
		"do not write `repeat(3, …)` or `repeat(4, …)`",
	} {
		if !strings.Contains(mobile, want) {
			t.Fatalf("mobile guide missing %q:\n%s", want, mobile)
		}
	}
}

func TestRenderCombinedModules(t *testing.T) {
	guide := Render([]string{"DATA_VIZ", " Diagram ", "interactive", "art", "elicitation"}, "")
	for _, section := range []string{"## SVG setup", "## Diagram types", "## Charts (Chart.js)", "## Art and illustration", "## Elicitation"} {
		if strings.Count(guide, section) != 1 {
			t.Fatalf("expected one %q section", section)
		}
	}
}

// The guide promises artifacts a stylesheet and icons; the host must supply
// every token it names, and no host loads an icon font.
func TestGuidePromisesOnlyWhatTheHostProvides(t *testing.T) {
	guide := Render([]string{"diagram", "interactive", "chart", "art", "elicitation"}, "")
	for _, token := range regexp.MustCompile(`--(?:color-(?:background|text|border)|border-radius)-[a-z]+`).FindAllString(guide, -1) {
		if !strings.Contains(artifacthost.Tokens, token+":") {
			t.Errorf("guide names %s, which the artifact host does not define", token)
		}
	}
	if strings.Contains(guide, `class="ti `) || strings.Contains(guide, "Tabler") {
		t.Error("guide shows icon-font icons, which no artifact host loads")
	}
}

func TestNativeGuidePreservesRequestedWebModules(t *testing.T) {
	native := Render([]string{"widgetkit"}, "mobile")
	mixed := Render([]string{"chart", "widgetkit"}, "mobile")
	if !strings.Contains(native, "jaz-widget/2") || strings.Contains(native, "Chart.js") ||
		!strings.Contains(mixed, native) || !strings.Contains(mixed, "## Charts (Chart.js)") {
		t.Fatal("guide lost a requested layout or included unrequested web instructions")
	}
}
