package localagent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz-harness/harness"
	"github.com/gluonfield/jaz-harness/schema"
)

type promptCall struct {
	id    json.RawMessage
	input harness.TurnRequest
}

// Admit prompts and cancellations in transport order. Peer.Serve dispatches
// requests in separate goroutines, which would lose that ordering.
func (b *bridge) Send(ctx context.Context, msg *jsonrpc.Message) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if b.lifetime.Err() != nil {
		return jsonrpc.ErrClosed
	}
	if msg.Method == acp.AgentMethodSessionCancel && msg.IsNotification() {
		b.mu.Lock()
		defer b.mu.Unlock()
		if b.cancel != nil {
			b.cancel()
		}
		return nil
	}
	if msg.Method != acp.AgentMethodSessionPrompt || !msg.IsRequest() {
		return b.MessageConn.Send(ctx, msg)
	}
	input, err := turnRequest(msg.Params)
	if err != nil {
		return b.reply(*msg.ID, acp.PromptResponse{}, jsonrpc.InvalidParams(err.Error(), nil))
	}
	b.mu.Lock()
	if b.session == nil || b.session.id != input.ThreadID {
		b.mu.Unlock()
		return b.reply(*msg.ID, acp.PromptResponse{}, jsonrpc.InvalidParams("unknown Jaz session", nil))
	}
	defer b.mu.Unlock()
	input.ShouldYield = b.HasPendingPrompt
	b.prompts = append(b.prompts, promptCall{id: *msg.ID, input: input})
	if len(b.prompts) == 1 {
		runCtx, cancel := context.WithCancel(b.lifetime)
		b.cancel = cancel
		go b.run(runCtx, input)
	}
	return nil
}

func (b *bridge) reply(id json.RawMessage, result acp.PromptResponse, failure *jsonrpc.Error) error {
	var msg *jsonrpc.Message
	var err error
	if failure != nil {
		msg, err = jsonrpc.NewErrorResponse(id, failure)
	} else {
		msg, err = jsonrpc.NewResult(id, result)
	}
	if err != nil {
		return err
	}
	return b.responses.Send(b.lifetime, msg)
}

func (b *bridge) HasPendingPrompt() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.prompts) > 1
}

func (b *bridge) run(ctx context.Context, input harness.TurnRequest) {
	b.session.usage = schema.Usage{}
	engine, err := b.engine(ctx)
	for {
		var result harness.TurnResult
		if err == nil {
			before := b.session.usage
			result, err = engine.RunTurn(ctx, input)
			// The final meter includes tool usage in addition to streamed requests.
			before.Add(result.Usage)
			b.session.usage = before
			if saveErr := b.session.save(context.WithoutCancel(ctx), b.cfg.StateDir); saveErr != nil {
				err = saveErr
			}
		}
		response := acp.PromptResponse{StopReason: acp.StopReasonEndTurn, Meta: map[string]any{"usage": b.session.usage}}
		var failure *jsonrpc.Error
		if errors.Is(err, context.Canceled) {
			response.StopReason = acp.StopReasonCancelled
		} else if err != nil {
			failure = jsonrpc.InternalError(err.Error(), nil)
		}
		finished, next := b.advance(err)
		for _, call := range finished {
			_ = b.reply(call.id, response, failure)
		}
		if next == nil {
			return
		}
		input = *next
		input.Resume = result.Continuation
	}
}

// The first request owns the current step. Acknowledge it as the next one
// takes over, batching adjacent text like Engine.Steer. Context and images
// stay with their own prompt.
func (b *bridge) advance(err error) ([]promptCall, *harness.TurnRequest) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err != nil || len(b.prompts) == 1 {
		b.cancel()
		b.cancel = nil
		finished := b.prompts
		b.prompts = nil
		return finished, nil
	}
	var text []string
	for _, call := range b.prompts[1:] {
		if len(call.input.Context) != 0 || len(call.input.Images) != 0 {
			break
		}
		text = append(text, call.input.Prompt)
	}
	n := max(1, len(text))
	finished := b.prompts[:n]
	b.prompts = b.prompts[n:]
	next := b.prompts[0].input
	if n > 1 {
		next.Prompt = strings.Join(text, "\n")
	}
	return finished, &next
}
