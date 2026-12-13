package acp

import (
	"strings"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/protocol"
)

type assistantChunk struct {
	id, text string
	phase    protocol.AssistantPhase
	replace  bool
}

func readAssistantChunk(event acpschema.AgentMessageChunkUpdate, text string) assistantChunk {
	id := derefString(event.MessageID)
	meta, _ := event.Meta[protocol.ACPAssistantMeta].(map[string]any)
	phase, _ := meta["phase"].(string)
	return assistantChunk{id: id, text: text, phase: protocol.ParseAssistantPhase(phase), replace: id != "" && meta["replace"] == true}
}

type assistantTurn struct {
	items               *protocol.Projector
	text, result, reply strings.Builder
	replyID             string
}

func (a *assistantTurn) append(text string, phase protocol.AssistantPhase) {
	a.text.WriteString(text)
	if phase != protocol.PhaseCommentary {
		a.result.WriteString(text)
	}
}

func (j *jobState) applyAssistantLocked(chunk assistantChunk, reply bool) {
	a := &j.assistant
	first := a.items == nil
	if first {
		a.items = protocol.NewProjector()
	}
	item := protocol.Event{
		Type: protocol.TypeACPMessage, Content: chunk.text, ProjectionKey: textRunID(chunk.id),
		ACP: &protocol.ACPEvent{AssistantPhase: chunk.phase},
	}
	if chunk.id == "" {
		item.ACP.TextRunID = "unlabelled"
	}
	if chunk.replace {
		item.ProjectionOp = protocol.ProjectionReplace
	}
	a.items.Apply(item)
	if chunk.replace {
		a.text.Reset()
		a.result.Reset()
		for _, event := range a.items.Events() {
			a.append(event.Content, event.ACP.AssistantPhase)
		}
		// Editing an earlier item cannot displace a later reply or reopen one closed by a tool.
		reply = reply && (first || a.replyID == chunk.id)
	} else {
		a.append(chunk.text, chunk.phase)
	}
	j.Assistant = a.text.String()
	j.savedAssistantLen = len(j.Assistant)
	j.Result = a.result.String()
	if !reply {
		return
	}
	if chunk.replace || a.replyID != chunk.id || chunk.phase == protocol.PhaseCommentary {
		j.endReplyLocked()
		a.replyID = chunk.id
	}
	if chunk.phase != protocol.PhaseCommentary {
		a.reply.WriteString(chunk.text)
		j.Reply = a.reply.String()
	}
}

func (j *jobState) endReplyLocked() {
	j.assistant.replyID = ""
	j.assistant.reply.Reset()
	j.Reply = ""
}
