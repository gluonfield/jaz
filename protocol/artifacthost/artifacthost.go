// Package artifacthost is the document environment Jaz gives every widget and
// artifact: the theme tokens, the widget stylesheet and one bridge script,
// shared by the app and public links so each renders the same wherever it is
// opened.
package artifacthost

import _ "embed"

// Tokens maps the theme tokens to the names the guides document. Every
// document gets it; the host supplies the token values.
//
//go:embed tokens.css
var Tokens string

// Widget styles a widget's bare elements and the guide's SVG classes. A whole
// page brings its own styles, so it never gets this.
//
//go:embed widget.css
var Widget string

// Bridge reports the document's height, links, errors and prompts to the
// host. A frame named {"jaz-theme":{"scheme","vars"}} also takes its theme
// from the name, before the document's own styles.
//
//go:embed bridge.js
var Bridge string
