package protocoltest

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/botcommitment"
)

func TestTaskDelivery(t *testing.T) {
	state := botcommitment.State{Status: botcommitment.InProgress}
	for _, call := range TaskDelivery(7) {
		raw, err := json.Marshal(call.Args)
		if err != nil {
			t.Fatal(err)
		}
		change, err := botcommitment.ParseInput(call.Tool, raw)
		var action botcommitment.Action
		if err == nil && call.Tool == "bot_task_update" {
			action, err = state.Plan(change)
		}
		if call.Error != "" {
			if err == nil || !strings.Contains(err.Error(), call.Error) {
				t.Fatalf("%s %s returned %v, want %q", call.Tool, raw, err, call.Error)
			}
			continue
		}
		if err != nil || action != botcommitment.Complete || change.ID != 7 || change.Message != Delivery {
			t.Fatalf("expected completion with delivery, got %+v (action %v): %v", change, action, err)
		}
		state.Status = change.Status
	}
}

func TestSteeringRetry(t *testing.T) {
	read := func(raw string) protocol.SubmitTurn {
		t.Helper()
		var input protocol.SubmitTurn
		if err := json.Unmarshal([]byte(raw), &input); err != nil {
			t.Fatal(err)
		}
		if err := input.NormalizeMode(); err != nil {
			t.Fatal(err)
		}
		input.NormalizeContent()
		return input
	}
	steer := read(Steer)
	if !steer.HasContent() || read(EmptyReply).HasContent() {
		t.Fatal("a steer needs user input beyond the reply reference")
	}
	if !reflect.DeepEqual(steer, read(Retry)) || reflect.DeepEqual(steer.ThreadPrompt, read(Conflict).ThreadPrompt) {
		t.Fatal("only equivalent selections may replay the steer")
	}
}
