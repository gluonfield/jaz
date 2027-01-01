package localagent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz-harness/harness"
)

type promptCall struct {
	input harness.TurnRequest
	reply chan promptResult
}

type promptResult struct {
	raw json.RawMessage
	err *jsonrpc.Error
}

// Peer dispatches requests in separate goroutines. Confirm admission in wire
// order, without waiting for tools or model output before accepting more input.
func (b *bridge) Send(ctx context.Context, msg *jsonrpc.Message) error {
	if !msg.IsRequest() || msg.Method != acp.AgentMethodSessionPrompt {
		return b.MessageConn.Send(ctx, msg)
	}
	b.sending.Lock()
	defer b.sending.Unlock()
	if err := b.MessageConn.Send(ctx, msg); err != nil {
		return err
	}
	select {
	case <-b.admitted:
		return nil
	case <-b.lifetime.Done():
		return b.lifetime.Err()
	}
}

func (b *bridge) submit(raw json.RawMessage) (<-chan promptResult, *jsonrpc.Error) {
	input, err := turnRequest(raw)
	if err != nil {
		return nil, jsonrpc.InvalidParams(err.Error(), nil)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.session == nil || b.session.id != input.ThreadID {
		return nil, jsonrpc.InvalidParams("unknown Jaz session", nil)
	}
	call := promptCall{input: input, reply: make(chan promptResult, 1)}
	if b.cancel != nil {
		b.pending = append(b.pending, call)
	} else {
		ctx, cancel := context.WithCancel(b.lifetime)
		b.cancel = cancel
		go b.run(ctx, call)
	}
	return call.reply, nil
}

func (b *bridge) hasPending() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.pending) > 0
}

func (b *bridge) run(ctx context.Context, call promptCall) {
	engine, err := b.engine(ctx)
	var result harness.TurnResult
	for {
		if err == nil {
			call.input.ShouldYield = b.hasPending
			result, err = engine.RunTurn(ctx, call.input)
			if saveErr := b.session.save(context.WithoutCancel(ctx), b.cfg.StateDir); saveErr != nil {
				err = saveErr
			}
		}
		var reply promptResult
		switch {
		case errors.Is(err, context.Canceled):
			reply.raw, reply.err = jsonrpc.EncodeResult(acp.PromptResponse{StopReason: acp.StopReasonCancelled})
		case err != nil:
			reply.err = jsonrpc.InternalError(err.Error(), nil)
		default:
			reply.raw, reply.err = jsonrpc.EncodeResult(map[string]any{"stopReason": acp.StopReasonEndTurn, "usage": result.Usage})
		}
		b.mu.Lock()
		if err != nil || len(b.pending) == 0 {
			b.cancel()
			b.cancel = nil
			call.reply <- reply
			for _, pending := range b.pending {
				pending.reply <- reply
			}
			b.pending = nil
			b.mu.Unlock()
			return
		}
		call.reply <- reply
		call = b.nextPrompt()
		call.input.Resume = result.Continuation
		b.mu.Unlock()
	}
}

// Like Engine.Steer, deliver adjacent text follow-ups in one model step.
// Structured input keeps its own context and attachments.
func (b *bridge) nextPrompt() promptCall {
	call := b.pending[0]
	b.pending = b.pending[1:]
	if len(call.input.Context) != 0 || len(call.input.Images) != 0 {
		return call
	}
	text := []string{call.input.Prompt}
	for len(b.pending) > 0 {
		next := b.pending[0]
		if len(next.input.Context) != 0 || len(next.input.Images) != 0 {
			break
		}
		b.pending = b.pending[1:]
		text = append(text, next.input.Prompt)
		call.reply <- promptResult{raw: json.RawMessage(`{"stopReason":"end_turn"}`)}
		call = next
	}
	call.input.Prompt = strings.Join(text, "\n")
	return call
}
