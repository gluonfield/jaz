package manifest

import shared "github.com/gluonfield/jaz/protocol/manifest"

var ErrNotPlugin = shared.ErrNotPlugin

const (
	MCPAuthPublic = "public"
	MCPAuthAPIKey = "api_key"
)

type Manifest = shared.Manifest
type Page = shared.Page

func SafeName(value string) bool {
	return shared.SafeName(value)
}
