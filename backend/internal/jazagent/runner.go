package jazagent

import (
	"context"
	"fmt"
	"strings"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/agent"
	"github.com/gluonfield/jaz/backend/internal/boards"
	"github.com/gluonfield/jaz/backend/internal/filepathx"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/media"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/tools"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	"github.com/gluonfield/jaz/protocol/prompt"
)

const VoiceModeNote = "Voice mode: the user spoke this message aloud and your final reply will be read out by text-to-speech. Keep the final response to a few short conversational sentences of plain prose — no markdown, lists, headings, or code blocks. Using tools is fine."

type Store interface {
	AdmitProviderInput(string, storage.Message) (int64, []provider.Message, map[string][]media.Ref, error)
	SaveProviderTail(string, int64, int64, []provider.Message, map[int]string, map[string][]media.Ref) (int64, error)
}

type PromptSource interface {
	SystemPromptForContext(context.Context, visualize.Surface) (string, error)
	TurnContext(context.Context, string, string) (prompt.Sections, error)
}

type Runner struct {
	Agent   *agent.Agent
	Store   Store
	Prompts PromptSource
	Log     *log.Logger
}

type Request struct {
	Session         storage.Session
	Message         string
	Attachments     []storage.Attachment
	VoiceMode       bool
	FromUser        bool
	ArtifactSurface string
	Context         prompt.Sections
	Completion      bool
}

func (req Request) surface() string {
	if req.ArtifactSurface == "" && req.Session.RuntimeRef != nil {
		return req.Session.RuntimeRef.ArtifactSurface
	}
	return req.ArtifactSurface
}

type UtilityRequest struct {
	Session storage.Session
	Message string
}

type TurnRequest struct {
	Messages  []provider.Message
	MediaRefs map[string][]media.Ref
	inputSeq  int64
	lastSeq   int64
}

func (turn TurnRequest) ProviderRequest(session storage.Session, definitions []tools.Definition) provider.Request {
	return provider.Request{
		Provider:        session.ModelProvider,
		Model:           session.Model,
		ReasoningEffort: session.ReasoningEffort,
		Messages:        turn.Messages,
		MediaRefs:       turn.MediaRefs,
		Tools:           definitions,
	}
}

func (r *Runner) Run(ctx context.Context, req Request) <-chan agent.StreamEvent {
	out := make(chan agent.StreamEvent)
	go func() {
		defer close(out)
		r.run(ctx, req, out)
	}()
	return out
}

func (r *Runner) RunUtility(ctx context.Context, req UtilityRequest) <-chan agent.StreamEvent {
	out := make(chan agent.StreamEvent)
	go func() {
		defer close(out)
		r.runUtility(ctx, req, out)
	}()
	return out
}

func (r *Runner) run(ctx context.Context, req Request, out chan<- agent.StreamEvent) {
	if r.Agent == nil {
		emit(out, agent.StreamEvent{Type: agent.StreamError, Error: "agent is not configured"})
		emit(out, agent.StreamEvent{Type: agent.StreamDone})
		return
	}
	turn, err := BuildRequest(ctx, r.Store, r.Prompts, req)
	if err != nil {
		emit(out, agent.StreamEvent{Type: agent.StreamError, Error: err.Error()})
		emit(out, agent.StreamEvent{Type: agent.StreamDone})
		return
	}
	runCtx := sessioncontext.WithSessionID(ctx, req.Session.ID)
	if req.Session.RuntimeRef != nil && strings.TrimSpace(req.Session.RuntimeRef.Cwd) != "" {
		runCtx = sessioncontext.WithCWD(runCtx, req.Session.RuntimeRef.Cwd)
	}
	for event := range r.Agent.Run(runCtx, turn.ProviderRequest(req.Session, r.toolDefinitions(req.surface()))) {
		if len(event.Messages) > 0 {
			if err := SaveSnapshot(r.Store, req.Session.ID, &turn, event); err != nil {
				if r.Log != nil {
					r.Log.Error("saving jaz agent turn messages failed", "session", req.Session.ID, "error", err)
				}
				emit(out, agent.StreamEvent{Type: agent.StreamError, Error: err.Error()})
				emit(out, agent.StreamEvent{Type: agent.StreamDone})
				return
			}
		}
		emit(out, event)
	}
}

func (r *Runner) runUtility(ctx context.Context, req UtilityRequest, out chan<- agent.StreamEvent) {
	if r.Agent == nil {
		emit(out, agent.StreamEvent{Type: agent.StreamError, Error: "agent is not configured"})
		emit(out, agent.StreamEvent{Type: agent.StreamDone})
		return
	}
	runCtx := sessioncontext.WithSessionID(ctx, req.Session.ID)
	if req.Session.RuntimeRef != nil && strings.TrimSpace(req.Session.RuntimeRef.Cwd) != "" {
		runCtx = sessioncontext.WithCWD(runCtx, req.Session.RuntimeRef.Cwd)
	}
	utility := *r.Agent
	utility.DeferTools = nil
	for event := range utility.Run(runCtx, provider.Request{
		Provider:        req.Session.ModelProvider,
		Model:           req.Session.Model,
		ReasoningEffort: req.Session.ReasoningEffort,
		Messages:        []provider.Message{provider.SystemMessage(prompt.Prefix(prompt.Thread, prompt.Chat, prompt.Utility)), provider.UserMessage(req.Message)},
		Tools:           []tools.Definition{},
	}) {
		emit(out, event)
	}
}

func (r *Runner) toolDefinitions(surface string) []tools.Definition {
	if r.Agent == nil || r.Agent.Tools == nil {
		return []tools.Definition{}
	}
	return ToolDefinitionsForSurface(r.Agent.Tools, surface)
}

func ToolDefinitionsForSurface(registry *tools.Registry, surface string) []tools.Definition {
	if registry == nil {
		return []tools.Definition{}
	}
	return registry.DefinitionsWhere(func(name string) bool {
		return includeToolForArtifactSurface(name, surface)
	})
}

// A routine run on a board publishes its tile's app with the native
// publish_app, which stands in for the inline renderer and for the library
// publish_app that jaztools serves under a prefixed name.
func includeToolForArtifactSurface(name, surface string) bool {
	boardPublish := name == boards.PublishMCPToolName
	if visualize.NormalizeSurface(surface) != visualize.SurfaceWidget {
		return !boardPublish
	}
	return boardPublish || !matchesToolName(name, visualize.ShowArtifactMCPToolName) && !matchesToolName(name, boards.PublishMCPToolName)
}

func matchesToolName(name, candidate string) bool {
	name = strings.TrimSpace(name)
	candidate = strings.TrimSpace(candidate)
	return name == candidate || strings.HasSuffix(name, "_"+candidate)
}

func BuildRequest(ctx context.Context, store Store, prompts PromptSource, req Request) (TurnRequest, error) {
	if store == nil {
		return TurnRequest{}, fmt.Errorf("message store is not configured")
	}
	session := req.Session
	ctx = mcpsession.With(ctx, session.ID)
	ctx = sessioncontext.WithSourceType(ctx, session.SourceType)
	ctx = sessioncontext.WithWorkspaceID(ctx, session.WorkspaceID)
	ctx = sessioncontext.WithSpaceID(ctx, session.SpaceID)
	workspace := ""
	surface := req.surface()
	if session.RuntimeRef != nil {
		workspace = session.RuntimeRef.Cwd
	}
	prefix := prompt.Prefix(prompt.Thread, prompt.Surface(surface), prompt.Direct)
	var sections prompt.Sections
	if prompts != nil {
		var err error
		prefix, err = prompts.SystemPromptForContext(ctx, visualize.NormalizeSurface(surface))
		if err != nil {
			return TurnRequest{}, err
		}
		sections, err = prompts.TurnContext(ctx, workspace, surface)
		if err != nil {
			return TurnRequest{}, err
		}
	}
	sections = append(sections, req.Context...)
	if req.VoiceMode {
		sections.Add(prompt.Voice, VoiceModeNote)
	}
	var policy, context prompt.Sections
	for _, section := range sections {
		if section.Kind == prompt.Instructions {
			policy = append(policy, section)
		} else {
			context = append(context, section)
		}
	}
	if len(req.Attachments) > 0 {
		context.Add(prompt.Attachments, MessageWithAttachmentLinks("", req.Attachments))
	}
	message := req.Message
	record := storage.UserMessageRecord(message, nil, req.Attachments)
	if req.Completion {
		record.Role = "developer"
		context.Add(prompt.Completion, message)
		message = ""
	}
	input := prompt.Freeze(context, message)
	input.Context = append(policy, context...)
	input.Policy = policy.Text()
	input.Manifest = prompt.BrokerRevision
	record.ProviderInput = &input
	record.FromUser = req.FromUser
	seq, history, mediaRefs, err := store.AdmitProviderInput(session.ID, record)
	if err != nil {
		return TurnRequest{}, err
	}
	for len(history) > 0 && history[0].OfSystem != nil {
		history = history[1:]
	}
	messages := append([]provider.Message{provider.SystemMessage(prefix)}, history...)
	messages = append(messages, storage.ProviderInputMessages(input)...)
	return TurnRequest{Messages: messages, MediaRefs: mediaRefs, inputSeq: seq, lastSeq: seq}, nil
}

func SaveSnapshot(store Store, sessionID string, turn *TurnRequest, event agent.StreamEvent) error {
	offset := len(turn.Messages)
	if len(event.Messages) <= offset {
		return nil
	}
	reasoning := make(map[int]string, len(event.ReasoningByMessage))
	for index, text := range event.ReasoningByMessage {
		if index >= offset {
			reasoning[index-offset] = text
		}
	}
	last, err := store.SaveProviderTail(sessionID, turn.inputSeq, turn.lastSeq, event.Messages[offset:], reasoning, event.MediaRefs)
	if err == nil {
		turn.lastSeq = last
	}
	return err
}

func MessageWithAttachmentLinks(message string, attachments []storage.Attachment) string {
	if len(attachments) == 0 {
		return message
	}
	var b strings.Builder
	b.WriteString(message)
	b.WriteString("\n\nAttachments:\n")
	for _, attachment := range attachments {
		fmt.Fprintf(&b, "- %s: %s\n", attachment.Name, attachmentLink(attachment))
	}
	return strings.TrimRight(b.String(), "\n")
}

func attachmentLink(attachment storage.Attachment) string {
	if strings.TrimSpace(attachment.ServerPath) != "" {
		return filepathx.FileURI(attachment.ServerPath)
	}
	return attachment.URI
}

func emit(out chan<- agent.StreamEvent, event agent.StreamEvent) {
	out <- event
}
