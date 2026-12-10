package acp

import (
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestVoiceContextSeparatesPromptFromUserMessage(t *testing.T) {
	request := "What files are here?"
	context := "User: Hello\nVoice: Hello. What can I help with?"
	contexts := storage.NormalizeMessageContexts([]storage.MessageContext{
		{Type: storage.ContextTypeVoice, ID: "call", RequestID: "handoff", Text: context},
	})
	input := freezeTurnPrompt(SendRequest{Message: request}, contexts, nil).Input
	turnContext := input.Context.Text()
	if input.Text != request || !strings.Contains(turnContext, "<voice_conversation>\n") || !strings.Contains(turnContext, context) {
		t.Fatalf("agent input = %+v", input)
	}
	record := storage.UserMessageRecord(request, contexts, nil)
	if record.Content != request {
		t.Fatalf("display message = %q", record.Content)
	}
	if len(record.Blocks) != 2 || record.Blocks[0].Type != storage.BlockTypeVoiceContext || record.Blocks[0].ID != "call" || record.Blocks[0].RequestID != "handoff" || record.Blocks[0].Text != context {
		t.Fatalf("stored context = %#v", record.Blocks)
	}
}
