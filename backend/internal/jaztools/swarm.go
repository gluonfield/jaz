package jaztools

import (
	"context"
	"errors"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/swarm"
	wire "github.com/gluonfield/jaz/protocol/swarm"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type swarmTools struct {
	service   *swarm.Service
	models    func(context.Context, acp.AgentOptionsRequest) (acp.AgentOptionsOutput, error)
	park      func(string) func()
	responses *toolResponses
}

type swarmInput struct {
	Action string          `json:"action" jsonschema:"title, add, models, model, status, kill, post, read, wait or plan"`
	Title  string          `json:"title,omitempty"`
	Text   string          `json:"text,omitempty" jsonschema:"Board post. Address peers with @name, a numbered group with @group, or everyone with @all."`
	After  *int64          `json:"after_seq,omitempty" jsonschema:"Read after this sequence. Omit to continue from your cursor."`
	Plan   *wire.SwarmPlan `json:"plan,omitempty"`
	swarm.AddInput
}

type swarmOutput struct {
	Overview *wire.SwarmOverview     `json:"overview,omitempty"`
	Members  []wire.SwarmMember      `json:"members,omitempty"`
	Message  *wire.SwarmMessage      `json:"message,omitempty"`
	Page     *swarm.BoardPage        `json:"page,omitempty"`
	Models   *acp.AgentOptionsOutput `json:"models,omitempty"`
	Waiting  *bool                   `json:"waiting,omitempty"`
}

func (s *Service) SetSwarm(service *swarm.Service, manager *acp.Manager) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.swarm = &swarmTools{service: service, models: manager.AgentOptions, park: manager.PrepareThreadPark, responses: &s.responses}
	s.syncSwarmTools(&s.thread, threadSurface)
	s.syncSwarmTools(&s.bot, botSurface)
}

func (s *Service) syncSwarmTools(slot *serverSlot, surface toolSurface) {
	if (surface != threadSurface && surface != botSurface) || slot.server == nil || slot.swarmTools || s.swarm == nil {
		return
	}
	mcp.AddTool(slot.server, &mcp.Tool{
		Name:        "swarm",
		Description: "Coordinate an explicitly requested Jaz swarm in this thread. Use title or plan to start a board, add with a name and brief to create a worker, and status to inspect it. Add accepts fork (member name or coordinator), tasks (one slice per worker), n (number of copies), and workspace (inherit or branch). Use models to discover eligible agents and model to change a waiting worker or choose your own model for the next turn with your name or no name. Use post for peer handoffs, read to advance your board cursor, wait to end the turn until addressed, and kill to stop a worker and clean up its isolated checkout. Set plan.done when the goal is reached.",
	}, s.swarm.call)
	slot.swarmTools = true
}

func (t *swarmTools) call(ctx context.Context, req *mcp.CallToolRequest, input swarmInput) (*mcp.CallToolResult, swarmOutput, error) {
	thread := mcpsession.SessionID(req)
	if thread == "" {
		return nil, swarmOutput{}, errors.New("swarm requires a Jaz thread")
	}
	service := t.service
	var output swarmOutput
	var err error
	switch strings.TrimSpace(input.Action) {
	case "title":
		output.Overview = new(wire.SwarmOverview)
		*output.Overview, err = service.Title(ctx, thread, input.Title)
	case "status":
		output.Overview = new(wire.SwarmOverview)
		*output.Overview, err = service.Overview(ctx, thread, 0)
	case "add":
		output.Members, err = service.Add(ctx, thread, input.AddInput)
	case "models":
		output.Models = new(acp.AgentOptionsOutput)
		*output.Models, err = t.models(ctx, acp.AgentOptionsRequest{Agent: input.Agent, Name: input.Model})
	case "model":
		err = service.Model(ctx, thread, input.Name, input.ModelChoice)
	case "kill":
		err = service.Kill(ctx, thread, input.Name)
	case "post":
		output.Message = new(wire.SwarmMessage)
		*output.Message, err = service.Post(ctx, thread, input.Text)
	case "read":
		output.Page = new(swarm.BoardPage)
		*output.Page, err = service.Read(ctx, thread, input.After)
	case "wait":
		park := t.park(thread)
		output.Waiting = new(bool)
		*output.Waiting, err = service.Wait(ctx, thread)
		if err == nil && *output.Waiting && park != nil && !t.responses.after(req, park) {
			err = errors.New("swarm wait requires a deliverable tool response")
		}
	case "plan":
		if input.Plan == nil {
			return nil, swarmOutput{}, errors.New("plan is required")
		}
		err = service.Plan(ctx, thread, *input.Plan)
	default:
		err = errors.New("unknown swarm action")
	}
	return nil, output, err
}
