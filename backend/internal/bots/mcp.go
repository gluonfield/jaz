package bots

import (
	"context"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/botcommitment"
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
	taskTool := func(name, title string) *mcp.Tool {
		tool := builtins[name]
		return &mcp.Tool{Name: name, Title: title, Description: tool.Description, InputSchema: tool.InputSchema}
	}
	mcp.AddTool(server, taskTool("bot_task_create", "Create a task"), t.CreateTask)
	mcp.AddTool(server, taskTool("bot_task_update", "Update a task"), t.UpdateTask)
	mcp.AddTool(server, taskTool("bot_task_list", "List unfinished tasks"), t.ListTasks)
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

type MCPTaskCreateInput = botcommitment.Input
type MCPTaskUpdateInput = botcommitment.Input

type MCPTaskOutput struct {
	ID int64 `json:"id"`
}

func (t *MCPTools) CreateTask(_ context.Context, req *mcp.CallToolRequest, input MCPTaskCreateInput) (*mcp.CallToolResult, MCPTaskOutput, error) {
	return t.changeTask(req, "bot_task_create", input)
}

func (t *MCPTools) UpdateTask(_ context.Context, req *mcp.CallToolRequest, input MCPTaskUpdateInput) (*mcp.CallToolResult, MCPTaskOutput, error) {
	return t.changeTask(req, "bot_task_update", input)
}

func (t *MCPTools) changeTask(req *mcp.CallToolRequest, tool string, input botcommitment.Input) (*mcp.CallToolResult, MCPTaskOutput, error) {
	change, err := input.Change(tool)
	if err != nil {
		return nil, MCPTaskOutput{}, err
	}
	id, err := t.service.Commit(mcpsession.SessionID(req), change)
	return nil, MCPTaskOutput{ID: id}, err
}

type MCPTasksOutput struct {
	Tasks []Owed `json:"tasks"`
}

func (t *MCPTools) ListTasks(_ context.Context, req *mcp.CallToolRequest, _ MCPListInput) (*mcp.CallToolResult, MCPTasksOutput, error) {
	tasks, err := t.service.Tasks(mcpsession.SessionID(req))
	return nil, MCPTasksOutput{Tasks: tasks}, err
}
