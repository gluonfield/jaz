package botcommitment

import (
	"testing"

	"github.com/gluonfield/jaz/protocol"
)

func TestBotThreadRows(t *testing.T) {
	question := func(id string, seq int64) protocol.Event {
		form, err := (protocol.AskUserInput{Questions: []protocol.UserQuestion{{ID: "q", Question: "Where?", Options: []string{"A", "B"}}}}).Permission("bot", id)
		if err != nil {
			t.Fatal(err)
		}
		return protocol.Event{Type: "permission_request", SessionID: "bot", Seq: seq, Permission: &form}
	}
	ambiguous := question("first", 1)
	directed := question("second", 2)
	directed.Permission.WorkerThreadID = "b"
	if directed.Permission.BindWorker([]string{"a"}) == nil {
		t.Fatal("accepted unrelated worker")
	}
	facts := ThreadFacts{
		Workers: []Thread{{ID: "a"}, {ID: "b", Moving: true}, {ID: "c", Archived: true}, {ID: "d", Status: "failed"}},
		Assignments: []Assignment{
			{ThreadID: "a", ID: 1, QuestionSeq: 1, Status: "waiting_for_user"},
			{ThreadID: "b", ID: 1, QuestionSeq: 1, Status: "waiting_for_user"},
			{ThreadID: "b", ID: 2, QuestionSeq: 2, Status: "waiting_for_user"},
			{ThreadID: "b", ID: 3, Status: "completed"},
		},
		Questions: map[string][]protocol.Event{"bot": {ambiguous, directed, {Type: "room_message", Seq: 3}}},
	}
	page := facts.Page("bot", 1)
	if !page.More || len(page.Threads) != 3 || len(page.Questions) != 1 || page.Questions[0].Seq != 1 || !page.Threads[0].Reviewing || page.Threads[2].Section != "resolved" {
		t.Fatalf("history or ambiguous question: %+v", page)
	}
	row := page.Threads[1]
	if row.Section != "waiting" || len(row.Questions) != 1 || row.Questions[0].SessionID != "bot" || row.Questions[0].Permission.ID != "second" {
		t.Fatalf("expected original bot question on one worker: %+v", row)
	}
	answer := protocol.TaskQuestionResponse("bot", "second", true)
	facts.Questions["bot"] = append(facts.Questions["bot"], protocol.Event{Type: "permission_response", Permission: &answer})
	page = facts.Page("bot", 2)
	if page.More || len(page.Questions) != 1 || page.Threads[1].Section != "working" || page.Threads[3].Section != "stopped" {
		t.Fatalf("after chat answer: %+v", page)
	}
}

func TestQuestionOwnersStaySeparateWhenWorkersDisappear(t *testing.T) {
	request := func(owner, worker string) protocol.Event {
		return protocol.Event{Seq: 1, SessionID: owner, Type: "permission_request", Permission: &protocol.ACPPermission{
			ID: "same", SessionID: owner, WorkerThreadID: worker, Status: "pending", Questions: []protocol.ACPQuestion{{ID: "q", Question: "Choose"}},
		}}
	}
	facts := ThreadFacts{
		Workers:     []Thread{{ID: "worker", Archived: true}},
		Assignments: []Assignment{{ID: 1, ThreadID: "missing", QuestionSeq: 1, Status: WaitingForUser}},
		Questions:   map[string][]protocol.Event{"bot": {request("bot", "missing")}, "worker": {request("worker", "")}},
	}
	page := facts.Page("bot", 1)
	if len(page.Questions) != 1 || page.Questions[0].SessionID != "bot" || page.Questions[0].Permission.WorkerThreadID != "" {
		t.Fatalf("lost unassigned form: %+v", page)
	}
	if len(page.Threads) != 1 || page.Threads[0].Section != "waiting" || len(page.Threads[0].Questions) != 1 || page.Threads[0].Questions[0].SessionID != "worker" {
		t.Fatalf("lost worker form: %+v", page.Threads)
	}
}
