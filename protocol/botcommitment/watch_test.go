package botcommitment_test

import (
	"testing"

	task "github.com/gluonfield/jaz/protocol/botcommitment"
)

func TestWatchBacksOffUntilProgress(t *testing.T) {
	now := int64(1_000_000)
	watch := task.Watch{Status: task.Pending, Progress: "0:0"}
	for i, delay := range []int64{30_000, 60_000, 120_000, 240_000} {
		if _, ok := watch.NextWake(now-1, true); i > 0 && ok {
			t.Fatalf("retry %d woke before its deadline", i)
		}
		got, ok := watch.NextWake(now, true)
		want := task.Retry{Progress: watch.Progress, Attempts: int64(i + 1), AtMS: now + delay}
		if !ok || got != want {
			t.Fatalf("retry %d = %+v, %v; want %+v", i, got, ok, want)
		}
		watch.Retry = got
		now = got.AtMS
	}
	if _, ok := watch.NextWake(now+86_400_000, true); ok {
		t.Fatal("unchanged work kept waking after the fourth attempt")
	}
	if !watch.Stalled() || !watch.Owed(now) {
		t.Fatal("the last reserved wake must still be dispatchable and the task visible")
	}
	watch.Progress = "1:3"
	now -= 1
	if next, ok := watch.NextWake(now, true); !ok || next.Attempts != 1 || next.AtMS != now+30_000 || next.Progress != watch.Progress {
		t.Fatalf("worker progress did not reset the retry: %+v, %v", next, ok)
	}
}

func TestWatchAdmissionRespectsCheckTimeAndTaskState(t *testing.T) {
	const now = 1_000_000
	for _, tt := range []struct {
		name    string
		status  string
		checkAt int64
		moving  bool
		blocked bool
		owed    bool
		stalled bool
	}{
		{name: "due", status: task.InProgress, checkAt: now, owed: true, stalled: true},
		{name: "future check defeats new progress", status: task.Pending, checkAt: now + 1, stalled: true},
		{name: "moving", status: task.InProgress, moving: true},
		{name: "prerequisite", status: task.Pending, blocked: true},
		{name: "user reply needs explicit resumption", status: task.WaitingForUser},
		{name: "dormant", status: task.Stopped},
		{name: "cancelled", status: task.Cancelled},
		{name: "completed", status: task.Completed},
	} {
		t.Run(tt.name, func(t *testing.T) {
			watch := task.Watch{
				Status: tt.status, CheckAtMS: tt.checkAt,
				Retry:    task.Retry{Progress: "1:2", Attempts: 2, AtMS: now + 60_000},
				Progress: "1:3", Moving: tt.moving, Blocked: tt.blocked,
			}
			if got := watch.Owed(now); got != tt.owed {
				t.Errorf("owed = %t, want %t", got, tt.owed)
			}
			if got := watch.Stalled(); got != tt.stalled {
				t.Errorf("stalled = %t, want %t", got, tt.stalled)
			}
			if _, ok := watch.NextWake(now, true); ok != tt.owed {
				t.Errorf("ready-bot wake = %t, want %t", ok, tt.owed)
			}
			if _, ok := watch.NextWake(now, false); ok {
				t.Error("busy bot received a new watchdog turn")
			}
		})
	}
}
