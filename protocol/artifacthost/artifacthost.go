// Package artifacthost is the document environment Jaz gives every artifact:
// one stylesheet and one bridge script, shared by the app and public links so
// an artifact renders the same wherever it is opened.
package artifacthost

import _ "embed"

// CSS maps the theme tokens to the names the artifact guide documents and
// styles bare elements. The host supplies the token values.
//
//go:embed host.css
var CSS string

// Bridge reports the document's height, links, errors and prompts to the
// host. A frame named {"jaz-theme":{"scheme","vars"}} also takes its theme
// from the name, before the document's own styles.
//
//go:embed bridge.js
var Bridge string
