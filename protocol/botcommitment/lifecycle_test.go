package botcommitment_test

import (
	"errors"
	"testing"
	"time"

	task "github.com/gluonfield/jaz/protocol/botcommitment"
)

func TestPlanTaskChange(t *testing.T) {
	check := time.UnixMilli(1_000_000)
	removeDependencies := []int64{}
	for _, tt := range []struct {
		name   string
		state  task.State
		change task.Change
		want   task.Action
	}{
		{name: "create", change: task.Change{Request: "Compare both supplier quotes"}, want: task.Create},
		{name: "missing request"},
		{name: "schedule active task", state: task.State{Status: task.Pending}, change: task.Change{ID: 1, CheckAt: &check}, want: task.Edit},
		{name: "deliver question", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.WaitingForUser, Message: "Which supplier?"}, want: task.Ask},
		{name: "revise question", state: task.State{Status: task.WaitingForUser}, change: task.Change{ID: 1, Message: "Which supplier?"}, want: task.Ask},
		{name: "question wait ignores watchdog schedule", state: task.State{Status: task.WaitingForUser}, change: task.Change{ID: 1, CheckAt: &check}},
		{name: "reply for current question", state: task.State{Status: task.WaitingForUser, QuestionSeq: 7, ReplySeq: 1}, change: task.Change{ID: 1, Status: task.InProgress, AnsweredQuestion: 7}, want: task.Edit},
		{name: "reply for stale question", state: task.State{Status: task.WaitingForUser, QuestionSeq: 7, ReplySeq: 1}, change: task.Change{ID: 1, Status: task.InProgress, AnsweredQuestion: 6}},
		{name: "receipt without reply", state: task.State{Status: task.WaitingForUser, QuestionSeq: 7}, change: task.Change{ID: 1, Status: task.Pending, AnsweredQuestion: 7}},
		{name: "stop with explanation", state: task.State{Status: task.WaitingForUser}, change: task.Change{ID: 1, Status: task.Stopped, Message: "No supplier offers it"}, want: task.Transition},
		{name: "stop without explanation", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.Stopped}},
		{name: "resume dormant work", state: task.State{Status: task.Stopped}, change: task.Change{ID: 1, Status: task.Pending, Message: "Supplier now stocks it"}, want: task.Transition},
		{name: "skip pending on dormant work", state: task.State{Status: task.Stopped}, change: task.Change{ID: 1, Status: task.InProgress, Message: "Continue"}},
		{name: "complete with delivery", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.Completed, Message: "Both quotes are attached"}, want: task.Complete},
		{name: "complete without delivery", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.Completed}},
		{name: "mix delivery and edit", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.Completed, Message: "Both quotes are attached", DependsOn: &removeDependencies}},
		{name: "complete dormant work", state: task.State{Status: task.Stopped}, change: task.Change{ID: 1, Status: task.Completed, Message: "Old quotes arrived"}},
		{name: "cancel dormant work", state: task.State{Status: task.Stopped}, change: task.Change{ID: 1, Status: task.Cancelled, Message: "Request withdrawn"}, want: task.Cancel},
		{name: "cancel a question wait", state: task.State{Status: task.WaitingForUser}, change: task.Change{ID: 1, Status: task.Cancelled, Message: "Request withdrawn"}, want: task.Cancel},
		{name: "reject unknown status", state: task.State{Status: task.Pending}, change: task.Change{ID: 1, Status: "done"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := tt.state.Plan(tt.change)
			if got != tt.want || (err != nil) != (tt.want == 0) {
				t.Fatalf("plan = %v, %v; want action %v", got, err, tt.want)
			}
		})
	}
}

func TestQuestionWaitRequiresCurrentDeliveryAndFreshReply(t *testing.T) {
	retry := task.Retry{Progress: "1:4", Attempts: 3, AtMS: 2_000_000}
	active := task.State{Status: task.InProgress, CheckAtMS: 1_000_000, Retry: retry}
	if _, err := active.Edit(task.WaitingForUser, 99, nil); !errors.Is(err, task.ErrNotOpen) {
		t.Fatalf("invented wait = %v", err)
	}
	wait, err := active.Ask(7)
	if want := (task.State{Status: task.WaitingForUser, QuestionSeq: 7, Retry: retry}); err != nil || wait != want {
		t.Fatalf("delivered question = %+v, %v; want %+v", wait, err, want)
	}
	if _, err := wait.Edit(task.Pending, wait.QuestionSeq, nil); !errors.Is(err, task.ErrNotOpen) {
		t.Fatalf("resume without user reply = %v", err)
	}

	wait.ReplySeq = 1
	if next, err := wait.Edit("", 0, nil); err != nil || next != wait {
		t.Fatalf("editing progress must keep the reply evidence: %+v, %v", next, err)
	}
	resumed, err := wait.Edit(task.Pending, wait.QuestionSeq, nil)
	if want := (task.State{Status: task.Pending, Retry: task.Retry{Progress: retry.Progress}}); err != nil || resumed != want {
		t.Fatalf("resume = %+v, %v; want %+v", resumed, err, want)
	}
	if _, err := resumed.Edit(task.WaitingForUser, wait.QuestionSeq, nil); !errors.Is(err, task.ErrNotOpen) {
		t.Fatalf("stale wait reinstated after resume: %v", err)
	}

	replacement, err := wait.Ask(8)
	if err != nil || replacement.QuestionSeq != 8 || replacement.ReplySeq != 0 {
		t.Fatalf("replacement question reused prior reply: %+v, %v", replacement, err)
	}
	replacement.ReplySeq = 2
	if _, err := replacement.Edit(task.Pending, wait.QuestionSeq, nil); !errors.Is(err, task.ErrNotOpen) {
		t.Fatalf("new reply was used with a replaced question: %v", err)
	}
}

func TestStopAndResumeClearOldStateAndRefuseLiveWork(t *testing.T) {
	state := task.State{
		Status: task.WaitingForUser, QuestionSeq: 7, ReplySeq: 1,
		Retry: task.Retry{Progress: "1:4", Attempts: 3, AtMS: 2_000_000},
	}
	if _, err := state.Transition(task.Stopped, true, false); !errors.Is(err, task.ErrWorking) {
		t.Fatalf("stop with live worker = %v", err)
	}
	if _, err := state.Transition(task.Stopped, false, true); !errors.Is(err, task.ErrStaged) {
		t.Fatalf("stop with staged delivery = %v", err)
	}
	stopped, err := state.Transition(task.Stopped, false, false)
	if want := (task.State{Status: task.Stopped}); err != nil || stopped != want {
		t.Fatalf("stop = %+v, %v; want %+v", stopped, err, want)
	}
	if _, err := stopped.Edit(task.Pending, 0, nil); !errors.Is(err, task.ErrNotOpen) {
		t.Fatalf("ordinary edit of stopped task = %v", err)
	}
	if _, err := stopped.Ask(8); !errors.Is(err, task.ErrNotOpen) {
		t.Fatalf("question reactivated stopped task: %v", err)
	}
	if _, err := task.Start(stopped.Status, false); !errors.Is(err, task.ErrNotOpen) {
		t.Fatalf("worker admitted to stopped task: %v", err)
	}
	if next, err := stopped.Transition(task.Pending, false, false); err != nil || next.Status != task.Pending {
		t.Fatalf("explicit resume = %+v, %v", next, err)
	}
	if _, err := task.Start(task.Pending, true); !errors.Is(err, task.ErrNotOpen) {
		t.Fatalf("worker admitted with unfinished prerequisite: %v", err)
	}
	if next, err := task.Start(task.Pending, false); err != nil || next != task.InProgress {
		t.Fatalf("start = %s, %v", next, err)
	}
}

func TestCompletionAndCancellationGuards(t *testing.T) {
	for _, tt := range []struct {
		current string
		target  string
		working bool
		want    error
	}{
		{task.InProgress, task.Completed, false, nil},
		{task.InProgress, task.Completed, true, task.ErrWorking},
		{task.WaitingForUser, task.Cancelled, false, nil},
		{task.InProgress, task.Cancelled, true, task.ErrWorking},
		{task.Stopped, task.Completed, false, task.ErrStopped},
		{task.Stopped, task.Cancelled, false, nil},
		{task.Completed, task.Cancelled, false, task.ErrNotOpen},
		{task.Cancelled, task.Completed, false, task.ErrNotOpen},
	} {
		if err := task.CheckClose(tt.current, tt.target, tt.working); !errors.Is(err, tt.want) {
			t.Errorf("%s to %s, working=%t: %v; want %v", tt.current, tt.target, tt.working, err, tt.want)
		}
	}
	if err := task.CheckRecipient(1, "requesting-worker", "requesting-bot", "Research"); err == nil {
		t.Error("delivery to another thread of the same bot was accepted")
	}
	if err := task.CheckRecipient(1, "requesting-worker", "requesting-worker", "Research"); err != nil {
		t.Fatalf("delivery to the requester failed: %v", err)
	}
}
