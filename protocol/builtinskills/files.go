// Package builtinskills carries the skills every Jaz install and Cloud sandbox ships, one folder per skill.
//
// anatomy is github.com/wheresryan22/anatomy at 689dcf9 (MIT) without its repository
// files, tests and built example pages, plus the Cloud sandbox note in SKILL.md.
package builtinskills

import "embed"

//go:embed pptx anatomy
var Files embed.FS
