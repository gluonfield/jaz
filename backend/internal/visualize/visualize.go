package visualize

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/canvas"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	ShowCanvasMCPToolName = "show_canvas"
	GuideDescription      = "Returns the design rules for the SVG and HTML fragments that show_widget renders in the chat. Request the modules that fit the work: diagram, chart, mockup, interactive, art or elicitation. Request widgetkit alone for native Home Screen and Mac widgets delivered by create_artifact. The canvas module instead returns this thread's editable canvas file, its format and how to present it. Call silently before the first show_widget call in a turn."

	MaxArtifactBytes = 5 << 20
)

type Surface string

const (
	SurfaceChat   Surface = "chat"
	SurfaceWidget Surface = "widget"
	SurfaceCanvas Surface = "canvas"
	SurfaceAtlas  Surface = "atlas"
)

func NormalizeSurface(surface string) Surface {
	switch Surface(strings.TrimSpace(surface)) {
	case SurfaceWidget, SurfaceCanvas, SurfaceAtlas:
		return Surface(strings.TrimSpace(surface))
	default:
		return SurfaceChat
	}
}

const (
	SavedMessage    = "Widget added to this conversation for display. Client rendering has not been confirmed."
	PreparedMessage = "Widget prepared for display in the transcript. Client rendering has not been confirmed."
	DisplayReminder = "Do not duplicate the widget in text or with another visualisation tool. Do not claim the user has already seen it."
)

type SessionEventAppender interface {
	AppendSessionEvents(id string, events ...sessionevents.Event) error
}

type SessionEventPublisher interface {
	Publish(event sessionevents.Event)
}

type SessionSource interface {
	LoadSession(id string) (storage.Session, error)
}

type GuideInput struct {
	Modules  []string `json:"modules,omitempty"`
	Platform string   `json:"platform,omitempty"`
}

type WidgetInput struct {
	LoadingMessages []string `json:"loading_messages"`
	Title           string   `json:"title"`
	HTML            string   `json:"html"`
}

type Service struct {
	Store    SessionEventAppender
	Sessions SessionSource
	Events   SessionEventPublisher
	Canvases *canvas.Service
}

func NewService(store SessionEventAppender, sessions SessionSource, events SessionEventPublisher, canvases *canvas.Service) *Service {
	return &Service{Store: store, Sessions: sessions, Events: events, Canvases: canvases}
}

func (t *Service) AddTo(server *mcp.Server) {
	t.AddGuideTo(server)
	t.AddShowWidgetTo(server)
	t.AddCanvasTo(server)
}

func (t *Service) AddGuideTo(server *mcp.Server) {
	mcp.AddTool(server, &mcp.Tool{
		Name:        protocol.ToolWidgetGuide,
		Title:       "Read widget guidance",
		Description: GuideDescription,
		InputSchema: GuideInputSchema(),
	}, t.ReadGuide)
}

func (t *Service) AddShowWidgetTo(server *mcp.Server) {
	tool := protocol.BuiltinTools()[protocol.ToolShowWidget]
	mcp.AddTool(server, &mcp.Tool{
		Name:        tool.Name,
		Title:       "Show widget",
		Description: tool.Description,
		InputSchema: tool.InputSchema,
	}, t.ShowWidget)
}

func (t *Service) ReadGuide(_ context.Context, req *mcp.CallToolRequest, input GuideInput) (*mcp.CallToolResult, any, error) {
	guide, err := t.Guide(mcpsession.SessionID(req), input)
	if err != nil {
		return nil, nil, err
	}
	return textResult(guide)
}

func (t *Service) ShowWidget(_ context.Context, req *mcp.CallToolRequest, input WidgetInput) (*mcp.CallToolResult, any, error) {
	artifact, err := BuildArtifact(input)
	if err != nil {
		return nil, nil, err
	}
	return t.PresentMCP(mcpsession.SessionID(req), &sessionevents.PresentationEvent{Kind: sessionevents.PresentationArtifact, Artifact: artifact})
}

func (t *Service) PresentMCP(sessionID string, artifact *sessionevents.PresentationEvent) (*mcp.CallToolResult, any, error) {
	text, err := t.Present(sessionID, artifact)
	if err != nil {
		return nil, nil, err
	}
	return textResult(text...)
}

// Present shows an artifact in the user's thread and keeps it in the transcript.
func (t *Service) Present(sessionID string, artifact *sessionevents.PresentationEvent) ([]string, error) {
	if sessionID == "" {
		return nil, errors.New("widget delivery requires a session")
	}
	session, err := t.Sessions.LoadSession(sessionID)
	if err != nil {
		return nil, err
	}
	if !session.PresentsToUser() {
		return []string{"Widget not displayed in the user's chat: this turn answers a bot or group. Use this turn's delivery channel to report the result."}, nil
	}
	artifact.Presented = true
	events := []sessionevents.Event{{SessionID: sessionID, Type: sessionevents.TypeArtifact, Artifact: artifact}}
	// A map shown again under its title in the same turn replaces the one it corrects.
	if artifact.Kind == sessionevents.PresentationMap && session.Turn != nil {
		events[0].ProjectionKey = fmt.Sprintf("map:%s:%d:%s", sessionID, session.Turn.StartedAt.UnixNano(), artifact.Map.Title)
		events[0].ProjectionOp = sessionevents.ProjectionReplace
	}
	if err := t.Store.AppendSessionEvents(sessionID, events...); err != nil {
		return nil, err
	}
	if t.Events != nil {
		t.Events.Publish(events[0])
	}
	return []string{SavedMessage, DisplayReminder}, nil
}

// textResult builds a text-only MCP result with a deliberately nil structured
// output. Any handler whose Out type isn't `any` makes the SDK emit an
// outputSchema + structuredContent, which some clients surface in place of
// content — dropping the text. Returning through this helper keeps Out as `any`
// by construction, so text-only tools can't silently reintroduce that.
func textResult(texts ...string) (*mcp.CallToolResult, any, error) {
	content := make([]mcp.Content, len(texts))
	for i, text := range texts {
		content[i] = &mcp.TextContent{Text: text}
	}
	return &mcp.CallToolResult{Content: content}, nil, nil
}

func BuildArtifact(input WidgetInput) (*sessionevents.ArtifactEvent, error) {
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return nil, errors.New("title is required")
	}
	code := input.HTML
	if err := ValidateWidgetHTML(code); err != nil {
		return nil, err
	}
	messages, err := normalizeLoadingMessages(input.LoadingMessages)
	if err != nil {
		return nil, err
	}
	return &sessionevents.ArtifactEvent{
		Title:           title,
		WidgetCode:      code,
		LoadingMessages: messages,
		ArtifactType:    ArtifactKind(code),
	}, nil
}

func ValidateWidgetHTML(code string) error {
	if strings.TrimSpace(code) == "" {
		return errors.New("html is required")
	}
	if len(code) > MaxArtifactBytes {
		return fmt.Errorf("html exceeds %d bytes", MaxArtifactBytes)
	}
	return nil
}

func ArtifactKind(code string) string {
	if strings.HasPrefix(strings.TrimSpace(strings.ToLower(code)), "<svg") {
		return "svg"
	}
	return "html"
}

func normalizeLoadingMessages(messages []string) ([]string, error) {
	out := make([]string, 0, min(len(messages), 4))
	for _, message := range messages {
		message = strings.TrimSpace(message)
		if message != "" {
			out = append(out, message)
		}
		if len(out) == 4 {
			break
		}
	}
	if len(out) == 0 {
		return nil, errors.New("loading_messages must contain at least one non-empty string")
	}
	return out, nil
}

func GuideInputSchema() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"modules": map[string]any{
				"type":        "array",
				"description": "Guidance modules to load.",
				"items": map[string]any{
					"type": "string",
					"enum": []string{"diagram", "mockup", "interactive", "data_viz", "art", "chart", "elicitation", "canvas", "widgetkit"},
				},
			},
			"platform": map[string]any{
				"type":        "string",
				"description": "The client platform the widget will render on: mobile when the prompt says Device: Mobile, otherwise desktop.",
			},
		},
	}
}
