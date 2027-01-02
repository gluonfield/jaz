package prompt

import (
	"encoding/json"
	"errors"
	"io"
)

type Verbosity string

const (
	Concise  Verbosity = "concise"
	Balanced Verbosity = "balanced"
	Detailed Verbosity = "detailed"
)

var responseStyles = map[Verbosity]string{
	Concise:  "Keep replies and Markdown documents concise. Lead with the answer and include only essential context.",
	Balanced: "Balance brevity and context in replies and Markdown documents. Explain the key reasons and trade-offs.",
	Detailed: "Give detailed replies and Markdown documents. Explain key steps and trade-offs, with examples where useful.",
}

func (v Verbosity) Valid() bool {
	_, ok := responseStyles[v]
	return ok
}

type ResponseSettings struct {
	Verbosity Verbosity `json:"response_verbosity"`
}

func DecodeResponseSettings(r io.Reader) (ResponseSettings, error) {
	var settings ResponseSettings
	data, err := io.ReadAll(r)
	if err != nil || json.Unmarshal(data, &settings) != nil || !settings.Verbosity.Valid() {
		return ResponseSettings{}, errors.New("response_verbosity must be concise, balanced or detailed")
	}
	return settings, nil
}
