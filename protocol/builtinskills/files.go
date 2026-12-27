// Package builtinskills carries the skills every Jaz install and Cloud sandbox ships, one folder per skill.
//
// anatomy is github.com/wheresryan22/anatomy at 689dcf9 (MIT) without its repository
// files, tests, built example pages and the kit modules nothing in it loads
// (turn-fixed, canvas-painter, gl-shared), plus the Cloud sandbox note in SKILL.md.
package builtinskills

import "embed"

//go:embed anatomy emil-design-eng impeccable make-interfaces-feel-better no-ai-slop pptx web-artifacts-builder
var Files embed.FS
