package protocol

// SessionEvent is the history and SSE envelope. The explicit Goal field keeps
// the stored goal timestamps out of the wire representation.
type SessionEvent struct {
	Event
	Goal *PublicGoal `json:"goal,omitempty"`
}

func (event Event) Wire(goal *PublicGoal) SessionEvent {
	return SessionEvent{Event: event, Goal: goal}
}

type Image struct {
	URL           string `json:"url,omitempty"`
	MediaType     string `json:"media_type,omitempty"`
	Base64        string `json:"base64,omitempty"`
	Detail        string `json:"detail,omitempty"`
	Path          string `json:"path,omitempty"`
	OmittedBase64 bool   `json:"omitted_base64,omitempty"`
	Base64Bytes   int    `json:"base64_bytes,omitempty"`
}

type Citation struct {
	Type      string `json:"type,omitempty"`
	URL       string `json:"url,omitempty"`
	Title     string `json:"title,omitempty"`
	CitedText string `json:"cited_text,omitempty"`
}
