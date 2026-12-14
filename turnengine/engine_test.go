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
	for _, mode := range []string{"interrupt", "cancel"} {
		if decision := active.Decide(Command{Mode: mode, ExpectedID: "previous"}); decision != Conflict {
			t.Fatalf("late %s chose %v", mode, decision)
		}
	}
}
