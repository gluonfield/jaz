package protocol

const (
	ACPTurnContextMeta = "jaz.dev/turnContext"
	ACPAssistantMeta   = "jaz.dev/assistant"
)

type ACPTurnContext struct {
	Application string `json:"application,omitempty"`
	Untrusted   string `json:"untrusted,omitempty"`
}
