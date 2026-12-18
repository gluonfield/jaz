// Package pptx carries the PowerPoint skill shared by Jaz and the Cloud sandbox.
package pptx

import _ "embed"

//go:embed SKILL.md
var Instructions string

//go:embed jaz_pptx.py
var Helper string
