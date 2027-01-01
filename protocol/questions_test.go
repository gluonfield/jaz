package protocol

import "testing"

func TestBotQuestionsKeepOnlyTheOwnersCurrentForms(t *testing.T) {
	request := func(seq int64, owner, id string) Event {
		p := ACPPermission{ID: id, SessionID: owner, Status: "pending", Questions: []ACPQuestion{{ID: "choice", Question: "Which?"}}}
		return Event{Type: "permission_request", Seq: seq, Permission: &p}
	}
	response := Event{Type: "permission_response", Permission: &ACPPermission{ID: "a", Status: "selected", Answers: map[string][]string{"choice": {"Both"}}}}
	events := []Event{request(1, "bot", "a"), request(2, "child", "b"), response, request(4, "bot", "c")}
	forms := BotQuestions(events, "bot", map[int64]bool{1: true})
	if len(forms) != 2 || forms[0].Seq != 1 || forms[0].Permission.Questions[0].Question != "Which?" || forms[0].Permission.Answers["choice"][0] != "Both" {
		t.Fatalf("linked forms: %+v", forms)
	}
	if !events[0].Permission.QuestionOpen() {
		t.Fatal("projecting a response mutated the request in history")
	}
	open := BotQuestions(events, "bot", nil)
	if len(open) != 1 || open[0].Seq != 4 {
		t.Fatalf("open forms: %+v", open)
	}
}
