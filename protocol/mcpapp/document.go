package mcpapp

import (
	_ "embed"
	"encoding/json"
	"mime"
	"regexp"
	"slices"
	"strings"
)

const (
	MIMEType          = "text/html;profile=mcp-app"
	SkybridgeMIMEType = "text/html+skybridge"
)

//go:embed sandbox.html
var Sandbox string

//go:embed bridge.js
var bridge string

type domains struct {
	Connect  []string `json:"connectDomains"`
	Resource []string `json:"resourceDomains"`
	Frame    []string `json:"frameDomains"`
	Base     []string `json:"baseUriDomains"`
}

type Entrypoint struct {
	Type       string   `json:"type"`
	Extensions []string `json:"extensions,omitempty"`
}

type Descriptor struct {
	ResourceURI string       `json:"resource_uri,omitempty"`
	Skybridge   bool         `json:"skybridge,omitempty"`
	Visibility  []string     `json:"visibility,omitzero"`
	Entrypoints []Entrypoint `json:"entrypoints,omitempty"`
}

func (d Descriptor) VisibleTo(audience string) bool {
	return d.Visibility == nil || slices.Contains(d.Visibility, audience)
}

type metadata struct {
	OpenAIUI struct {
		Entrypoints []Entrypoint `json:"entrypoints"`
	} `json:"openai/ui"`
	UI struct {
		ResourceURI string   `json:"resourceUri"`
		Visibility  []string `json:"visibility"`
		CSP         domains  `json:"csp"`
	} `json:"ui"`
	ResourceURI string `json:"ui/resourceUri"`
	Template    string `json:"openai/outputTemplate"`
	Visibility  string `json:"openai/visibility"`
	Accessible  *bool  `json:"openai/widgetAccessible"`
	Legacy      struct {
		domains
		ConnectSnake  []string `json:"connect_domains"`
		ResourceSnake []string `json:"resource_domains"`
		FrameSnake    []string `json:"frame_domains"`
		BaseSnake     []string `json:"base_uri_domains"`
	} `json:"openai/widgetCSP"`
}

func decode(meta map[string]any) metadata {
	var result metadata
	raw, err := json.Marshal(meta)
	if err == nil {
		_ = json.Unmarshal(raw, &result)
	}
	return result
}

func Describe(meta map[string]any) Descriptor {
	if len(meta) == 0 {
		return Descriptor{}
	}
	m := decode(meta)
	d := Descriptor{Visibility: m.visibility(), Entrypoints: m.OpenAIUI.Entrypoints}
	switch {
	case strings.HasPrefix(m.UI.ResourceURI, "ui://"):
		d.ResourceURI = m.UI.ResourceURI
	case strings.HasPrefix(m.ResourceURI, "ui://"):
		d.ResourceURI = m.ResourceURI
	case strings.HasPrefix(m.Template, "ui://"):
		d.ResourceURI = m.Template
		d.Skybridge = true
	}
	return d
}

func (m metadata) visibility() []string {
	if m.UI.Visibility != nil {
		return m.UI.Visibility
	}
	private := m.Visibility == "private"
	disabled := m.Accessible != nil && !*m.Accessible
	switch {
	case private && disabled:
		return []string{}
	case private:
		return []string{"app"}
	case disabled:
		return []string{"model"}
	default:
		return nil
	}
}

func ResourceMIME(media string, legacy bool) string {
	kind, params, err := mime.ParseMediaType(media)
	if legacy && err == nil && kind == "text/html" && params["profile"] == "" {
		return SkybridgeMIMEType
	}
	return media
}

func IsHTML(media string) bool {
	kind, params, err := mime.ParseMediaType(media)
	return err == nil && (kind == SkybridgeMIMEType || kind == "text/html" && (params["profile"] == "mcp-app" || params["profile"] == ""))
}

var (
	origin  = regexp.MustCompile(`^(?i:https?|wss?)://(\*|(\*\.)?[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)*)(:(\d+|\*))?$`)
	doctype = regexp.MustCompile(`^(?i)\s*<!doctype\s+html\s*>`)
)

func sources(options ...[]string) string {
	var allowed string
	for _, list := range options {
		if list == nil {
			continue
		}
		for _, domain := range list {
			if origin.MatchString(domain) || domain == "data:" || domain == "blob:" {
				allowed += " " + domain
			}
		}
		break
	}
	return allowed
}

func restricted(options ...[]string) string {
	allowed := sources(options...)
	if allowed == "" {
		return " 'none'"
	}
	return allowed
}

func (m metadata) policy() string {
	c, l := m.UI.CSP, m.Legacy
	res := sources(c.Resource, l.Resource, l.ResourceSnake)
	return strings.Join([]string{
		"default-src 'none'",
		"script-src 'unsafe-inline' 'unsafe-eval'" + res,
		"style-src 'unsafe-inline'" + res,
		"img-src data: blob:" + res,
		"media-src data: blob:" + res,
		"font-src data:" + res,
		"connect-src" + restricted(c.Connect, l.Connect, l.ConnectSnake),
		"frame-src" + restricted(c.Frame, l.Frame, l.FrameSnake),
		"base-uri" + restricted(c.Base, l.Base, l.BaseSnake),
		"form-action 'none'",
	}, "; ")
}

func Document(html, media string, meta map[string]any) string {
	at := len(doctype.FindString(html))
	kind, _, _ := mime.ParseMediaType(media)
	mode := ""
	if kind == SkybridgeMIMEType {
		mode = " data-skybridge"
	}
	return html[:at] + `<meta http-equiv="Content-Security-Policy" content="` + decode(meta).policy() + `"><script` + mode + `>` + bridge + `</script>` + html[at:]
}
