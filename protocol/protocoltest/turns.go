package protocoltest

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/gluonfield/jaz/protocol"
)

type Submit func(body string, status int) protocol.TurnSubmission

func BusyTurn(t testing.TB, activeID string, submit Submit, input func(route, body string, status int) []byte) protocol.Turn {
	t.Helper()
	submit(EmptyReply, 400)
	waiting := submit(Queue, 202)
	if !waiting.Queued || waiting.Replayed || waiting.Turn.Status != "queued" || waiting.Turn.ClientRequestID != "later" || waiting.Turn.ID == "" || waiting.Turn.ID == activeID {
		t.Fatalf("queue receipt = %+v", waiting)
	}
	queued := submit(Queue, 200)
	if !queued.Replayed || !queued.Queued || queued.Turn.ID != waiting.Turn.ID {
		t.Fatalf("queue retry = %+v", queued)
	}
	const drop = `{"mode":"queue","text":"discard me","client_request_id":"discard"}`
	discarded := submit(drop, 202)
	input("/queue", fmt.Sprintf(`{"op":"delete","id":%q}`, discarded.Turn.ID), 200)
	submit(drop, 409)
	sent := submit(Steer, 200)
	if sent.Queued || sent.Replayed || sent.Turn.ID != activeID || sent.Turn.ClientRequestID != "change" || sent.Turn.Status != "steered" {
		t.Fatalf("steer receipt = %+v, active turn = %s", sent, activeID)
	}
	retry := submit(Retry, 200)
	if !retry.Replayed || retry.Queued || retry.Turn != sent.Turn {
		t.Fatalf("steer retry = %+v, original = %+v", retry, sent)
	}
	submit(Conflict, 409)
	for _, route := range []string{"/steer", "/agent/input"} {
		var got protocol.InputResult
		raw := input(route, Retry, 200)
		if err := json.Unmarshal(raw, &got); err != nil || got.Action != "steered" || !got.Signaled || !got.Replayed || got.ClientRequestID != "change" || got.Turn.ID != activeID {
			t.Fatalf("%s steer retry = %s (%v)", route, raw, err)
		}
		input(route, Conflict, 409)
	}
	return waiting.Turn
}

func WaitingSend(t testing.TB, submit Submit) protocol.Turn {
	t.Helper()
	sent := submit(`{"mode":"steer","text":"first follow-up, block until cancelled","client_request_id":"followup"}`, 202)
	if sent.Queued || sent.Replayed || sent.Turn.Status != "submitted" || sent.Turn.ClientRequestID != "followup" || sent.Turn.ID == "" {
		t.Fatalf("waiting send = %+v", sent)
	}
	retry := submit(`{"mode":"queue","text":"first follow-up, block until cancelled","client_request_id":"followup"}`, 200)
	if !retry.Replayed || retry.Queued || retry.Turn != sent.Turn {
		t.Fatalf("waiting send retry = %+v, original = %+v", retry, sent)
	}
	return sent.Turn
}

func CancelTurn(t testing.TB, activeID string, cancel func() (bool, string)) {
	t.Helper()
	if canceled, id := cancel(); !canceled || id != activeID {
		t.Fatalf("cancel = %t, %q, want active turn %q", canceled, id, activeID)
	}
	if canceled, id := cancel(); canceled || id != "" {
		t.Fatalf("idle cancel = %t, %q", canceled, id)
	}
}
