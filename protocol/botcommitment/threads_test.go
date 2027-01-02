package botcommitment

import (
	"strconv"
	"testing"
	"time"

	"github.com/gluonfield/jaz/protocol"
)

func TestBotThreadRetiresOnlyWorkerQuestionsCoveredByClosure(t *testing.T) {
	question := func(owner string, ms int64) protocol.Event {
		return protocol.Event{SessionID: owner, Type: "permission_request", Seq: ms, At: time.UnixMilli(ms),
			Permission: &protocol.ACPPermission{ID: strconv.FormatInt(ms, 10), SessionID: owner, Status: "pending",
				Questions: []protocol.ACPQuestion{{ID: "q", Question: "Continue?"}}}}
	}
	for _, status := range []string{Completed, Cancelled} {
		facts := ThreadFacts{
			Workers:     []Thread{{ID: "worker"}},
			Assignments: []Assignment{{ThreadID: "worker", ID: 1, Status: status, ClosedMS: 10}},
			Questions:   map[string][]protocol.Event{"worker": {question("worker", 8)}, "bot": {question("bot", 8)}},
		}
		page := facts.Page("bot", 1)
		want := "resolved"
		if status == Cancelled {
			want = "stopped"
		}
		if row := page.Threads[0]; row.Section != want || len(row.Questions) != 0 || len(page.Questions) != 1 {
			t.Fatalf("closed task: %+v", page)
		}
		facts.Assignments = append(facts.Assignments, Assignment{ThreadID: "worker", ID: 2, Status: InProgress, OpenedMS: 11})
		facts.Questions["worker"] = append(facts.Questions["worker"], question("worker", 12))
		if row := facts.Page("bot", 1).Threads[0]; row.Section != "waiting" || len(row.Questions) != 1 || row.Questions[0].Seq != 12 {
			t.Fatalf("new worker question: %+v", row)
		}
		facts.Assignments[1].OpenedMS = 5
		if row := facts.Page("bot", 1).Threads[0]; len(row.Questions) != 2 {
			t.Fatalf("an overlapping assignment lost a question: %+v", row)
		}
	}
}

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
	if !page.More || len(page.Threads) != 3 || len(page.Questions) != 1 || page.Questions[0].Seq != 1 || page.Threads[2].Section != "resolved" {
		t.Fatalf("history or ambiguous question: %+v", page)
	}
	if a := page.Threads[0]; a.Section != "waiting" || a.Reviewing || len(a.Questions) != 0 {
		t.Fatalf("an idle sibling should wait without duplicating the shared form: %+v", a)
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

func TestWaitingThreadsDoNotConsumeHistory(t *testing.T) {
	facts := ThreadFacts{
		Workers: []Thread{{ID: "a"}, {ID: "b"}, {ID: "c"}, {ID: "d", Moving: true}, {ID: "e"}, {ID: "f"}},
		Assignments: []Assignment{
			{ThreadID: "a", ID: 1, Status: Completed, ClosedMS: 1},
			{ThreadID: "a", ID: 2, Status: WaitingForUser, QuestionSeq: 7},
			{ThreadID: "a", ID: 3, Status: WaitingForUser, QuestionSeq: 8},
			{ThreadID: "a", ID: 8, Status: WaitingForUser, QuestionSeq: 7},
			{ThreadID: "b", ID: 2, Status: WaitingForUser, QuestionSeq: 7},
			{ThreadID: "c", ID: 4, Status: WaitingForUser, QuestionSeq: 9},
			{ThreadID: "d", ID: 5, Status: WaitingForUser, QuestionSeq: 8},
			{ThreadID: "e", ID: 6, Status: InProgress},
			{ThreadID: "f", ID: 7, Status: Completed, ClosedMS: 2, QuestionSeq: 7},
			{ThreadID: "f", ID: 9, Status: WaitingForUser, ClosedMS: 3, QuestionSeq: 8},
		},
		Questions: map[string][]protocol.Event{"bot": {
			{SessionID: "bot", Seq: 8, Type: "room_message", RoomMessage: &protocol.RoomMessageEvent{Speaker: "bot", Text: "When?"}},
			{SessionID: "bot", Seq: 7, Type: "room_message", RoomMessage: &protocol.RoomMessageEvent{Speaker: "bot", Text: "Where?"}},
			{SessionID: "bot", Seq: 9, Type: "room_message", RoomMessage: &protocol.RoomMessageEvent{Speaker: "user", Text: "Unrelated"}},
		}},
	}
	page := facts.Page("bot", 1)
	if page.More || len(page.Questions) != 0 || len(page.Threads) != 6 {
		t.Fatalf("wrong history or duplicate questions: %+v", page)
	}
	for i, want := range []string{"waiting", "waiting", "waiting", "working", "working", "resolved"} {
		row := page.Threads[i]
		if row.Section != want || row.Reviewing != (row.ID == "e") || len(row.Questions) != []int{2, 1, 0, 0, 0, 0}[i] {
			t.Fatalf("unexpected thread: %+v", row)
		}
	}
	if q := page.Threads[0].Questions; q[0].Seq != 7 || q[1].Seq != 8 {
		t.Fatalf("wrong question order: %+v", q)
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
