package swarm

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"
)

func TestPeerWakeCursorAndGroupRouting(t *testing.T) {
	at := time.Date(2026, 12, 7, 18, 0, 0, 0, time.UTC)
	board := Board{
		Swarm: Swarm{ThreadID: "root", Title: "Build"},
		Members: []SwarmMember{
			{ThreadID: "root", Name: "coordinator", State: Waiting},
			{ThreadID: "worker-b", Name: "build-2", State: Working},
			{ThreadID: "worker-a", Name: "build-1", State: Waiting},
			{ThreadID: "worker-c", Name: "build-3", State: Killed},
		},
	}
	first := board.Post("coordinator", "Can @BUILD review? Email a@other.com.\nScreenshot: `runs/one image.png`\n Screenshot: runs/one image.png", at)
	if want := []string{"build-1", "build-2"}; !reflect.DeepEqual(first.Mentions, want) || !reflect.DeepEqual(first.Screenshots, []string{"runs/one image.png"}) {
		t.Fatalf("first post = %+v", first)
	}
	if _, wake := board.Members[1].PendingWake(); wake {
		t.Fatal("a working peer was woken")
	}
	board.SetMemberState("worker-b", Waiting, at)
	if seq, wake := board.Members[1].PendingWake(); !wake || seq != first.Seq {
		t.Fatalf("pending while parking = %d, %v", seq, wake)
	}
	board.Members[1].LastNudgedSeq = first.Seq
	if _, wake := board.Members[1].PendingWake(); wake {
		t.Fatal("already nudged")
	}
	board.Members[2].LastReadSeq = first.Seq
	if _, wake := board.Members[2].PendingWake(); wake {
		t.Fatal("already read")
	}
	broadcast := board.Post("build-2", "@all ready", at)
	if want := []string{"build-1", "coordinator"}; !reflect.DeepEqual(broadcast.Mentions, want) {
		t.Fatalf("broadcast = %+v", broadcast)
	}
	board.SetMemberState("worker-c", Waiting, at)
	if board.Members[3].State != Killed || board.HeadSeq != 2 {
		t.Fatalf("terminal state or sequence lost: %+v", board)
	}
}

func TestStallRequiresQuietUnfinishedPlan(t *testing.T) {
	at := time.Date(2026, 12, 7, 18, 0, 0, 0, time.UTC)
	delay := 3 * time.Minute
	board := Board{
		Swarm: Swarm{ThreadID: "root"},
		Members: []SwarmMember{
			{ThreadID: "root", Name: "coordinator", State: Waiting},
			{ThreadID: "worker", Name: "worker", State: Working},
		},
		Plan: &SwarmPlan{Goal: SwarmGoal{Title: "Build"}},
	}
	board.Progress(at)
	if board.Stall(at.Add(delay), delay) {
		t.Fatal("working board was flagged")
	}
	parked := at.Add(time.Minute)
	board.SetMemberState("worker", Stopped, parked)
	expiry := parked.Add(delay)
	if board.Stall(expiry.Add(-time.Nanosecond), delay) || !board.Stall(expiry, delay) {
		t.Fatal("wait timestamp did not govern stall")
	}
	message := board.Address("watchdog", "coordinator", "Review the plan.", expiry)
	board.Alerted = true
	if board.Stall(expiry.Add(delay), delay) || !reflect.DeepEqual(message.Mentions, []string{"coordinator"}) {
		t.Fatalf("watchdog repeated or targeted the wrong member: %+v", message)
	}
	board.Members[0].LastNudgedSeq = message.Seq
	board.Progress(expiry)
	board.Plan.Done = true
	if board.Stall(expiry.Add(delay), delay) {
		t.Fatal("completed plan was flagged")
	}
}

func TestSwarmOverviewWireGolden(t *testing.T) {
	at := time.Date(2026, 12, 7, 18, 0, 0, 0, time.UTC)
	board := Board{
		Swarm: Swarm{ThreadID: "root", Title: "Build"},
		Members: []SwarmMember{
			{ThreadID: "root", Name: "coordinator", Agent: "codex", State: Working},
			{ThreadID: "worker", Name: "review", ParentID: "root", Agent: "antigravity", Model: "neon", State: Waiting, Cursor: Cursor{WaitSince: at}},
		},
		Plan: &SwarmPlan{Goal: SwarmGoal{Title: "Verify changes", Line: "Review the render"}, Groups: []SwarmGroup{
			{Title: "Review", Tasks: []SwarmTask{{Title: "Check screenshot", Member: "review"}}},
		}},
	}
	message := board.Post("coordinator", "@review take a look\nScreenshot: runs/result.png", at)
	overview := SwarmOverview{Swarm: board.Swarm, Members: board.Members, Messages: []SwarmMessage{message}, Plan: board.Plan}
	got, err := json.MarshalIndent(overview, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile("testdata/overview.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(append(got, '\n'), want) {
		t.Fatalf("overview wire differs:\n%s", got)
	}
}
