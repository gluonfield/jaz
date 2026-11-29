package messagepayload

import "testing"

func TestImplicitCanvasPageDoesNotStartAMessage(t *testing.T) {
	location := []MessageContext{{Type: ContextTypeCanvas, Page: "layout", Text: "Design"}}
	if HasMessageContent(" ", location, nil) {
		t.Fatal("the active page alone must not start a message")
	}
	if !HasMessageContent("add here", location, nil) || !HasMessageContent("", location, []Attachment{{ID: "drawing"}}) {
		t.Fatal("a request or attachment on the active page must remain sendable")
	}
	if !HasMessageContent("", []MessageContext{{Type: ContextTypeCanvas, Page: "layout", ID: "part"}}, nil) {
		t.Fatal("an explicitly selected item must remain sendable")
	}
}

func TestReplyAccompaniesAMessageWithoutBeingOne(t *testing.T) {
	reply := []MessageContext{{Type: ContextTypeReply, ID: " m12 ", Role: "assistant", Text: " the draft "}}
	if HasMessageContent("", reply, nil) {
		t.Fatal("a reply with nothing said must not start a message")
	}
	got := NormalizeMessageContexts(append(reply, MessageContext{Type: ContextTypeReply, ID: "m13", Role: "system", Text: "not a speaker"}))
	if len(got) != 1 || got[0] != (MessageContext{Type: ContextTypeReply, ID: "m12", Role: "assistant", Text: "the draft"}) {
		t.Fatalf("NormalizeMessageContexts() = %#v", got)
	}
}
