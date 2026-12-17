package bots

import (
	"context"
	"encoding/json"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/botcommitment"
	"github.com/gluonfield/jaz/protocol/botdoc"
	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type MCPTools struct {
	service *Service
}

func NewMCPTools(service *Service) *MCPTools {
	return &MCPTools{service: service}
}

func (t *MCPTools) AddTo(server *mcp.Server) {
	mcp.AddTool(server, &mcp.Tool{
		Name:        "list_bots",
		Title:       "List Jaz bots",
		Description: "List the user's Jaz bots and group chats with their ids.",
	}, t.List)
	mcp.AddTool(server, &mcp.Tool{
		Name:        "message_bot",
		Title:       "Message a Jaz bot",
		Description: "Send a message to a Jaz bot or post it to a group chat. Delivery is asynchronous: a bot's reply arrives later as a new turn in this thread, so do not wait for it.",
	}, t.Message)
}

// AddBotTo adds the tools only a bot's own thread gets.
// Task policy lives in the bot prompt so native tool declarations stay small.
func (t *MCPTools) AddBotTo(server *mcp.Server) {
	mcp.AddTool(server, &mcp.Tool{
		Name:        "send_message",
		Title:       "Send a chat message",
		Description: "Send a text message as yourself. In a group chat turn it posts to the group, when answering a bot it goes to that bot, and otherwise it reaches the user in your chat. App presentation tools can also deliver a visible answer; do not repeat a result the host has already presented.",
	}, t.Send)
	builtins := protocol.BuiltinTools()
	server.AddTool(botTool[File](builtins[botdoc.Get], "Read bot document"), t.document)
	server.AddTool(botTool[File](builtins[botdoc.Update], "Update bot document"), t.document)
	server.AddTool(botTool[botcommitment.Result](builtins["bot_task_create"], "Create a task"), t.task)
	server.AddTool(botTool[botcommitment.Result](builtins["bot_task_update"], "Update a task"), t.task)
	server.AddTool(botTool[botcommitment.List](builtins["bot_task_list"], "List unfinished tasks"), t.task)
}

func botTool[Out any](tool protocol.BuiltinTool, title string) *mcp.Tool {
	output, err := jsonschema.For[Out](nil)
	if err != nil {
		panic(err)
	}
	return &mcp.Tool{Name: tool.Name, Title: title, Description: tool.Description, InputSchema: tool.InputSchema, OutputSchema: output}
}

type MCPListInput struct{}

type MCPBot struct {
	ID      string   `json:"id"`
	Kind    string   `json:"kind"`
	Name    string   `json:"name"`
	Members []string `json:"members,omitempty"`
}

type MCPListOutput struct {
	Bots []MCPBot `json:"bots"`
}

func (t *MCPTools) List(_ context.Context, req *mcp.CallToolRequest, _ MCPListInput) (*mcp.CallToolResult, MCPListOutput, error) {
	ws := t.service.ActiveWorkspaceID()
	if sessionID := mcpsession.SessionID(req); sessionID != "" {
		if session, err := t.service.store.LoadSession(sessionID); err == nil {
			ws = normalizeWorkspaceID(session.WorkspaceID)
		}
	}
	bots, err := t.service.ListForWorkspace(ws)
	if err != nil {
		return nil, MCPListOutput{}, err
	}
	out := MCPListOutput{Bots: make([]MCPBot, 0, len(bots))}
	for _, bot := range bots {
		out.Bots = append(out.Bots, MCPBot{ID: bot.ID, Kind: bot.Kind, Name: bot.Name, Members: bot.Members})
	}
	return nil, out, nil
}

type MCPMessageInput struct {
	Bot     string  `json:"bot" jsonschema:"bot or group id, a bot:<id> mention target, or the exact name"`
	Message string  `json:"message"`
	Done    []int64 `json:"done,omitempty" jsonschema:"Your task ids whose requested outcomes this message actually delivers to this bot; a finished worker alone is not enough. It goes to the thread that asked and the tasks close as it arrives."`
}

type MCPMessageOutput struct {
	Delivered bool `json:"delivered"`
}

func (t *MCPTools) Message(_ context.Context, req *mcp.CallToolRequest, input MCPMessageInput) (*mcp.CallToolResult, MCPMessageOutput, error) {
	if err := t.service.Message(mcpsession.SessionID(req), input.Bot, input.Message, input.Done...); err != nil {
		return nil, MCPMessageOutput{}, err
	}
	return nil, MCPMessageOutput{Delivered: true}, nil
}

type MCPSendInput struct {
	Message string  `json:"message"`
	Done    []int64 `json:"done,omitempty" jsonschema:"Your task ids whose requested outcomes this message actually delivers; a finished worker alone is not enough. They close as it reaches whoever they are owed to. bot_task_update with status completed also delivers and closes a task."`
}

type MCPSendOutput struct {
	Sent bool `json:"sent"`
}

func (t *MCPTools) Send(_ context.Context, req *mcp.CallToolRequest, input MCPSendInput) (*mcp.CallToolResult, MCPSendOutput, error) {
	if err := t.service.Say(mcpsession.SessionID(req), input.Message, input.Done...); err != nil {
		return nil, MCPSendOutput{}, err
	}
	return nil, MCPSendOutput{Sent: true}, nil
}

func (t *MCPTools) document(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	kind, edit, err := botdoc.Parse(req.Params.Name, req.Params.Arguments)
	if err != nil {
		return botResult(nil, err)
	}
	thread, err := t.service.store.LoadSession(mcpsession.SessionID(req))
	if err != nil || thread.Archived {
		return botResult(nil, storage.ErrBotNotFound)
	}
	if thread.SourceType != storage.SourceBot && thread.SourceType != storage.SourceBotMember {
		return botResult(nil, storage.ErrBotNotFound)
	}
	id := thread.Owner()
	if thread.SourceType == storage.SourceBotMember {
		seat, err := t.service.store.LoadMembershipByThread(thread.ID)
		if err != nil || seat.BotID != id {
			return botResult(nil, storage.ErrBotNotFound)
		}
	}
	if !isBotInWorkspace(t.service.store, id, thread.WorkspaceID) {
		return botResult(nil, storage.ErrBotNotFound)
	}
	if edit == nil {
		return botResult(ReadDocument(ctx, t.service.store, id, kind))
	}
	return botResult(t.service.saveDocument(ctx, id, kind, *edit, "file_changed"))
}

func (t *MCPTools) task(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	name := req.Params.Name
	change, err := botcommitment.ParseInput(name, req.Params.Arguments)
	if err != nil {
		return botResult(nil, err)
	}
	session := mcpsession.SessionID(req)
	if name == "bot_task_list" {
		tasks, err := t.service.Tasks(ctx, session)
		return botResult(botcommitment.List{Tasks: tasks}, err)
	}
	id, err := t.service.Commit(session, change)
	return botResult(botcommitment.Result{ID: id}, err)
}

func botResult(out any, err error) (*mcp.CallToolResult, error) {
	if err != nil {
		var result mcp.CallToolResult
		result.SetError(err)
		return &result, nil
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	return &mcp.CallToolResult{StructuredContent: json.RawMessage(raw), Content: []mcp.Content{&mcp.TextContent{Text: string(raw)}}}, nil
}
