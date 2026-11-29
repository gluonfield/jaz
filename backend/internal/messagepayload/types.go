package messagepayload

import (
	"slices"
	"strings"
)

const (
	ContextTypeSelection         = "selection"
	ContextTypeVoice             = "voice"
	ContextTypeBrowserAnnotation = "browser_annotation"
	// ContextTypeCanvas names the active Page and optionally a selected item ID.
	ContextTypeCanvas = "canvas"
	// ContextTypeApp is what an MCP App's view, named by its tool in ID, reports
	// of its state through ui/update-model-context.
	ContextTypeApp = "app"
	// ContextTypeReply names the earlier message this one answers: ID is the
	// key its element carries in the transcript, Role who wrote it and Text an
	// excerpt of it.
	ContextTypeReply = "reply"
)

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

func HasMessageContent(message string, contexts []MessageContext, attachments []Attachment) bool {
	return strings.TrimSpace(message) != "" || len(attachments) > 0 || slices.ContainsFunc(NormalizeMessageContexts(contexts), func(context MessageContext) bool {
		return context.Type != ContextTypeApp && context.Type != ContextTypeReply && (context.Type != ContextTypeCanvas || context.ID != "")
	})
}

func SelectionContexts(selections []string) []MessageContext {
	if len(selections) == 0 {
		return nil
	}
	out := make([]MessageContext, 0, len(selections))
	for _, selection := range selections {
		if selection = strings.TrimSpace(selection); selection != "" {
			out = append(out, MessageContext{Type: ContextTypeSelection, Text: selection})
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func NormalizeMessageContexts(contexts []MessageContext) []MessageContext {
	if len(contexts) == 0 {
		return nil
	}
	out := make([]MessageContext, 0, len(contexts))
	for _, context := range contexts {
		switch context.Type {
		case ContextTypeVoice:
			if id := strings.TrimSpace(context.ID); id != "" {
				out = append(out, MessageContext{Type: ContextTypeVoice, ID: id, RequestID: strings.TrimSpace(context.RequestID), Text: strings.TrimSpace(context.Text)})
			}
		case ContextTypeSelection:
			text := strings.TrimSpace(context.Text)
			if text != "" {
				out = append(out, MessageContext{Type: ContextTypeSelection, Text: text, Comment: strings.TrimSpace(context.Comment)})
			}
		case ContextTypeCanvas:
			id := strings.TrimSpace(context.ID)
			page := strings.TrimSpace(context.Page)
			if id != "" || page != "" {
				if page == "" {
					page = "page-1"
				}
				out = append(out, MessageContext{Type: ContextTypeCanvas, Page: page, ID: id, Text: strings.TrimSpace(context.Text)})
			}
		case ContextTypeApp:
			id := strings.TrimSpace(context.ID)
			text := strings.TrimSpace(context.Text)
			if id != "" && text != "" {
				out = append(out, MessageContext{Type: ContextTypeApp, ID: id, Text: text})
			}
		case ContextTypeReply:
			text := strings.TrimSpace(context.Text)
			if text != "" && (context.Role == "user" || context.Role == "assistant") {
				out = append(out, MessageContext{Type: ContextTypeReply, ID: strings.TrimSpace(context.ID), Role: context.Role, Text: text})
			}
		case ContextTypeBrowserAnnotation:
			annotation := NormalizeBrowserAnnotation(context.BrowserAnnotation)
			if annotation != nil {
				out = append(out, MessageContext{Type: ContextTypeBrowserAnnotation, BrowserAnnotation: annotation})
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func NormalizeBrowserAnnotation(annotation *BrowserAnnotation) *BrowserAnnotation {
	if annotation == nil {
		return nil
	}
	next := *annotation
	next.URL = strings.TrimSpace(next.URL)
	next.Frame = strings.TrimSpace(next.Frame)
	next.Target = strings.TrimSpace(next.Target)
	next.Selector = strings.TrimSpace(next.Selector)
	next.Path = strings.TrimSpace(next.Path)
	next.RequestedChanges = strings.TrimSpace(next.RequestedChanges)
	next.Comment = strings.TrimSpace(next.Comment)
	next.ScreenshotAttachmentID = strings.TrimSpace(next.ScreenshotAttachmentID)
	if next.Frame == "" {
		next.Frame = "top document"
	}
	if next.URL == "" && next.Target == "" && next.Selector == "" && next.RequestedChanges == "" && next.Comment == "" {
		return nil
	}
	return &next
}
