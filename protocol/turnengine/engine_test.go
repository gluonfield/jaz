package turnengine

import "testing"

func TestRetryResolvesBothAliasesInEitherOrder(t *testing.T) {
	turn := Receipt[string]{Key: "turn", Fingerprint: "same"}
	steer := Receipt[string]{Key: "voice", Fingerprint: "same", Steered: true}
	for _, pair := range [][]Receipt[string]{{turn, steer}, {steer, turn}} {
		got, decision := Resolve(pair, "same")
		if decision != Replay || got.Key != turn.Key {
			t.Fatalf("retry selected %+v (%v)", got, decision)
		}
		for _, conflict := range []Receipt[string]{
			{Key: "voice", Fingerprint: "changed", Steered: true},
			{Key: "turn", Fingerprint: "same", Discarded: true},
			{Key: "other", Fingerprint: "same"},
		} {
			if _, decision := Resolve(append(pair, conflict), "same"); decision != Conflict {
				t.Fatalf("accepted a conflicting alias: %+v", conflict)
			}
		}
	}
}

func TestLateControlCannotStopASuccessor(t *testing.T) {
	active := State{ActiveID: "successor"}
	for _, mode := range []Mode{InterruptMode, CancelMode} {
		if decision := active.Decide(Command{Mode: mode, ExpectedID: "previous"}); decision != Conflict {
			t.Fatalf("late %s chose %v", mode, decision)
		}
	}
}

func TestLateInputNeverSteersASuccessor(t *testing.T) {
	state := State{ActiveID: "second", CanSteer: true, Queue: []string{"waiting"}}
	for mode, want := range map[Mode]Action{SendMode: Submit, SteerMode: Conflict, PromoteMode: Conflict, ImmediateMode: Conflict, QueueMode: Enqueue} {
		if got := state.Decide(Command{Mode: mode, ExpectedID: "first", ID: "waiting"}); got != want {
			t.Fatalf("late %s: got %v, want %v", mode, got, want)
		}
	}
}

func TestRecoveryPreservesTerminalReceiptsAndRequiresIdleQueue(t *testing.T) {
	for _, status := range []string{"failed", "completed", "interrupted"} {
		if got := (Delivery{StoredStatus: status}).Status(); got != status {
			t.Fatalf("%s retry became %s", status, got)
		}
	}
	if got := (Delivery{StoredStatus: "completed", Steered: true}).Status(); got != "steered" {
		t.Fatalf("a consumed steer replayed the terminal status of its parent: %s", got)
	}
	recovery := Command{Mode: RecoverMode}
	for state, want := range map[string]Action{"idle": Idle, "busy": Idle, "stalled": PromoteNext} {
		s := State{Waiting: state != "idle"}
		if state == "busy" {
			s.ActiveID = "active"
		}
		if got := s.Decide(recovery); got != want {
			t.Fatalf("%s recovery chose %v", state, got)
		}
	}
}
