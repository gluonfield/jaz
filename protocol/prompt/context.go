package prompt

import (
	"slices"
	"strings"
)

type Kind string

const (
	Instructions   Kind = "instructions"
	Project        Kind = "project"
	Identity       Kind = "identity"
	Memory         Kind = "memory"
	Environment    Kind = "environment"
	Skills         Kind = "skills"
	Connections    Kind = "connections"
	Capabilities   Kind = "capabilities"
	Routine        Kind = "routine"
	Board          Kind = "board"
	Tasks          Kind = "tasks"
	Attachments    Kind = "attachments"
	MessageContext Kind = "message_context"
	Mode           Kind = "mode"
	Voice          Kind = "voice"
	Completion     Kind = "completion"
)

type Section struct {
	Kind Kind   `json:"kind"`
	Text string `json:"text"`
}

type Sections []Section

func (s *Sections) Add(kind Kind, text string) {
	if text != "" {
		*s = append(*s, Section{Kind: kind, Text: text})
	}
}

func (s Sections) Text() string {
	parts := make([]string, len(s))
	for i, section := range s {
		parts[i] = section.Text
	}
	return strings.Join(parts, "\n\n")
}

type Input struct {
	Revision string   `json:"revision"`
	Context  Sections `json:"context,omitempty"`
	Policy   string   `json:"policy,omitempty"`
	Manifest string   `json:"manifest,omitempty"`
	Text     string   `json:"text"`
}

func Freeze(sections Sections, message string) Input {
	text := message
	if len(sections) > 0 {
		text = sections.Text()
		if message != "" {
			text += "\n\n" + message
		}
	}
	return Input{Revision: Revision, Context: slices.Clone(sections), Text: text}
}
