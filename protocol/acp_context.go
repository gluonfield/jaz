package protocol

const ACPTurnContextMeta = "jaz.dev/turnContext"

type ACPTurnContext struct {
	Application string `json:"application,omitempty"`
	Untrusted   string `json:"untrusted,omitempty"`
}
