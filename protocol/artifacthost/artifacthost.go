// Package artifacthost is the document environment Jaz gives every widget and
// artifact: the theme tokens, the widget stylesheet and one bridge script,
// shared by the app and public links so each renders the same wherever it is
// opened.
package artifacthost

import _ "embed"

// Tokens maps the theme tokens to the names the guides document and draws
// scrollbars as the app does. Every document gets it; the host supplies the
// token values.
var Tokens = tokens + scrollbarCSS

//go:embed tokens.css
var tokens string

// The app draws its own scrollbars with these two files too. A scrollbar stays
// thin and out of sight until the person scrolls its box, as macOS overlay
// scrollbars do, also where the platform keeps a classic bar (a Mac with a
// mouse, Windows, Linux). Scrolls a page makes on its own, such as following a
// streaming reply, stay quiet.
//
//go:embed scrollbars.css
var scrollbarCSS string

//go:embed scrollbars.js
var scrollbarScript string

// Widget styles a widget's bare elements and the guide's SVG classes. A whole
// page brings its own styles, so it never gets this.
//
//go:embed widget.css
var Widget string

// Bridge reports the document's height, links, errors and prompts to the
// host, and shows a scrollbar while its box scrolls. A frame named
// {"jaz-theme":{"scheme","vars"}} also takes its theme from the name, before
// the document's own styles.
var Bridge = bridge + scrollbarScript

//go:embed bridge.js
var bridge string
