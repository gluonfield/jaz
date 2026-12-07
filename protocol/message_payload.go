package protocol

type MessageContext struct {
	ID                string             `json:"id,omitempty"`
	Page              string             `json:"page,omitempty"`
	RequestID         string             `json:"request_id,omitempty"`
	Type              string             `json:"type"`
	Role              string             `json:"role,omitempty"`
	Text              string             `json:"text,omitempty"`
	Comment           string             `json:"comment,omitempty"`
	BrowserAnnotation *BrowserAnnotation `json:"browser_annotation,omitempty"`
}

type BrowserAnnotation struct {
	URL                    string                    `json:"url,omitempty"`
	Frame                  string                    `json:"frame,omitempty"`
	Target                 string                    `json:"target,omitempty"`
	Selector               string                    `json:"selector,omitempty"`
	Path                   string                    `json:"path,omitempty"`
	NodePosition           BrowserAnnotationPosition `json:"node_position,omitempty"`
	Viewport               BrowserAnnotationViewport `json:"viewport,omitempty"`
	RequestedChanges       string                    `json:"requested_changes,omitempty"`
	Comment                string                    `json:"comment,omitempty"`
	ScreenshotAttachmentID string                    `json:"screenshot_attachment_id,omitempty"`
}

type BrowserAnnotationPosition struct {
	X int `json:"x,omitempty"`
	Y int `json:"y,omitempty"`
}

type BrowserAnnotationViewport struct {
	Width  int `json:"width,omitempty"`
	Height int `json:"height,omitempty"`
}

// Reaction is one emoji on a message: how many people gave it and whether the
// reader is one of them.
type Reaction struct {
	Emoji       string `json:"emoji"`
	Count       int    `json:"count"`
	ReactedByMe bool   `json:"reacted_by_me"`
}

type Attachment struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	MimeType   string `json:"mime_type,omitempty"`
	Size       int64  `json:"size,omitempty"`
	URI        string `json:"uri,omitempty"`
	ServerPath string `json:"server_path,omitempty"`
}
