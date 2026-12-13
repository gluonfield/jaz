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
	dependencies := []int64{2}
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
		{name: "clear reminder when asking", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.WaitingForUser, Message: "Which supplier?", CheckAt: &time.Time{}}, want: task.Ask},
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
		{name: "empty optional inputs on delivery", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.Completed, Message: "Both quotes are attached", DependsOn: removeDependencies, CheckAt: &time.Time{}}, want: task.Complete},
		{name: "mix delivery and dependencies", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.Completed, Message: "Both quotes are attached", DependsOn: dependencies}},
		{name: "mix cancellation and check", state: task.State{Status: task.InProgress}, change: task.Change{ID: 1, Status: task.Cancelled, Message: "Withdrawn", CheckAt: &check}},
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
	wait.CheckAtMS = active.CheckAtMS
	cleanWait := wait
	cleanWait.CheckAtMS = 0
	if next, err := wait.Edit("", 0, nil); err != nil || next != cleanWait {
		t.Fatalf("editing must preserve the reply and clear the old check: %+v, %v", next, err)
	}
	if next, err := wait.Edit("", 0, &time.Time{}); err != nil || next != cleanWait {
		t.Fatalf("explicit clear must preserve the reply: %+v, %v", next, err)
	}
	resumed, err := wait.Edit(task.Pending, wait.QuestionSeq, nil)
	if want := (task.State{Status: task.Pending, Retry: task.Retry{Progress: retry.Progress}}); err != nil || resumed != want {
		t.Fatalf("resume = %+v, %v; want %+v", resumed, err, want)
	}
	check := time.UnixMilli(3_000_000)
	if next, err := wait.Edit(task.Pending, wait.QuestionSeq, &check); err != nil || next.CheckAtMS != check.UnixMilli() {
		t.Fatalf("resume did not schedule the new check: %+v, %v", next, err)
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

func TestEditRejectsScheduledCheckAfterTaskStartsWaiting(t *testing.T) {
	check := time.UnixMilli(1_000_000)
	active := task.State{Status: task.InProgress}
	change := task.Change{ID: 1, CheckAt: &check}
	if action, err := active.Plan(change); err != nil || action != task.Edit {
		t.Fatalf("plan active check = %v, %v", action, err)
	}
	waiting, err := active.Ask(7)
	if err != nil {
		t.Fatal(err)
	}
	_, want := waiting.Plan(change)
	if want == nil {
		t.Fatal("plan accepted a check while waiting for the user")
	}
	for _, status := range []string{"", task.WaitingForUser} {
		if next, err := waiting.Edit(status, waiting.QuestionSeq, change.CheckAt); !errors.Is(err, want) {
			t.Errorf("edit with status %q = %+v, %v; want %v", status, next, err, want)
		}
	}
}

func TestStopAndResumeClearOldStateAndRefuseLiveWork(t *testing.T) {
	activity := task.Activity{Status: task.WaitingForUser, LiveWorker: true}
	if _, err := activity.Transition(task.Stopped); !errors.Is(err, task.ErrWorking) {
		t.Fatalf("stop with live worker = %v", err)
	}
	activity.LiveWorker = false
	activity.StagedDelivery = true
	if _, err := activity.Transition(task.Stopped); !errors.Is(err, task.ErrStaged) {
		t.Fatalf("stop with staged delivery = %v", err)
	}
	activity.StagedDelivery = false
	activity.RunningOrQueued = true
	stopped, err := activity.Transition(task.Stopped)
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
	if next, err := (task.Activity{Status: stopped.Status}).Transition(task.Pending); err != nil || next.Status != task.Pending {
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
		activity task.Activity
		target   string
		want     error
	}{
		{task.Activity{Status: task.InProgress}, task.Completed, nil},
		{task.Activity{Status: task.InProgress, LiveWorker: true}, task.Completed, nil},
		{task.Activity{Status: task.InProgress, RunningOrQueued: true}, task.Completed, task.ErrWorking},
		{task.Activity{Status: task.WaitingForUser}, task.Cancelled, nil},
		{task.Activity{Status: task.InProgress, RunningOrQueued: true}, task.Cancelled, task.ErrWorking},
		{task.Activity{Status: task.InProgress, StagedDelivery: true}, task.Cancelled, task.ErrStaged},
		{task.Activity{Status: task.InProgress, StagedDelivery: true}, task.Completed, nil},
		{task.Activity{Status: task.Stopped}, task.Completed, task.ErrStopped},
		{task.Activity{Status: task.Stopped}, task.Cancelled, nil},
		{task.Activity{Status: task.Completed}, task.Cancelled, task.ErrNotOpen},
		{task.Activity{Status: task.Cancelled}, task.Completed, task.ErrNotOpen},
	} {
		if err := tt.activity.CheckClose(tt.target); !errors.Is(err, tt.want) {
			t.Errorf("%+v to %s: %v; want %v", tt.activity, tt.target, err, tt.want)
		}
	}
	if err := (task.Activity{Status: task.Pending}).CheckClose(task.InProgress); err == nil {
		t.Error("an open status was accepted as a closure")
	}
	if err := task.CheckRecipient(1, "requesting-worker", "requesting-bot", "Research"); err == nil {
		t.Error("delivery to another thread of the same bot was accepted")
	}
	if err := task.CheckRecipient(1, "requesting-worker", "requesting-worker", "Research"); err != nil {
		t.Fatalf("delivery to the requester failed: %v", err)
	}
}
