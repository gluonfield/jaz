package acp_test

import (
	"slices"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/protocol"
)

func TestACPAssistantPhasesSurviveTheTurnAndTranscriptReload(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	thread, err := jaz.manager.Spawn(jaz.ctx, acp.SpawnRequest{ACPAgent: acp.AgentCodex, Slug: "phased-reply"})
	if err != nil {
		t.Fatal(err)
	}
	jaz.write(thread.SessionID, "answer in the final reply and emit a partial answer")
	events, err := store.LoadSessionEvents(thread.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	var phases []protocol.AssistantPhase
	var text []string
	for _, event := range protocol.CompactTranscript(events) {
		if event.Type == protocol.TypeACPMessage {
			phases = append(phases, event.ACP.AssistantPhase)
			text = append(text, event.Content)
		}
	}
	wantPhases := []protocol.AssistantPhase{
		protocol.PhaseCommentary, protocol.PhasePartialAnswer, protocol.PhaseCommentary, protocol.PhaseFinalAnswer,
	}
	wantText := []string{"Let me check the log.", "The checks passed.", "Found it.", finalReply}
	if !slices.Equal(phases, wantPhases) || !slices.Equal(text, wantText) {
		t.Fatalf("reloaded assistant text = %q / %q, want %q / %q", phases, text, wantPhases, wantText)
	}
}
