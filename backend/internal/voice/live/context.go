package live

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wins/jaz/backend/internal/bots"
	"github.com/wins/jaz/backend/internal/instructions"
	"github.com/wins/jaz/backend/internal/memoryservice"
	"github.com/wins/jaz/backend/internal/storage"
)

type startupContext struct {
	instructions string
	briefing     string
	history      []conversationLine
}

func (c startupContext) prompt() string {
	var out strings.Builder
	out.WriteString(c.instructions)
	out.WriteString(c.briefing)
	if len(c.history) > 0 {
		out.WriteString("\n\n## Recent bot conversation")
		for _, line := range c.history {
			fmt.Fprintf(&out, "\n%s: %s", line.role, line.text)
		}
	}
	return out.String()
}

func (s *Service) startupContext(ctx context.Context, sessionID, chatContext string) (startupContext, error) {
	ordinary := startupContext{instructions: fmt.Sprintf(voiceInstructions, "Jaz") + "\n\n" + chatContext}
	if sessionID == "" {
		return ordinary, nil
	}
	thread, err := s.store.LoadSession(sessionID)
	if err != nil || thread.SourceType != storage.SourceBot {
		return ordinary, err
	}
	bot, err := s.store.LoadBot(thread.ID)
	if err != nil || bot.Kind != bots.KindBot {
		return ordinary, err
	}
	name := cmp.Or(thread.Title, "Jaz")
	var policy strings.Builder
	fmt.Fprintf(&policy, voiceInstructions, name)
	var briefing strings.Builder
	fmt.Fprintf(&briefing, "\n\nThis call continues the existing bot chat. The spoken name for this call is %q, even if a previous reply uses a different name. Treat tasks, memory, tool activity and earlier conversation as background. Delegate new work, task changes and deeper memory lookups to the selected chat agent.", name)
	if thread.RuntimeRef != nil {
		fmt.Fprintf(&briefing, "\nSelected chat agent: %s. Model: %s. Status: %s.", thread.RuntimeRef.Agent, thread.Model, thread.Status)
	}
	if thread.RuntimeRef != nil && thread.RuntimeRef.Cwd != "" {
		for _, file := range []struct {
			kind instructions.Kind
			name string
			max  int
			out  *strings.Builder
		}{
			{instructions.KindBots, "Bot instructions (BOTS.md)", 8 << 10, &policy},
			{instructions.KindMemory, "Bot memory (MEMORY.md)", 6 << 10, &briefing},
		} {
			doc, err := s.instructions.Get(ctx, instructions.Key{Scope: instructions.ScopeBot, ScopeID: thread.ID, Kind: file.kind})
			if err != nil {
				return startupContext{}, err
			}
			writeSection(file.out, file.name, doc.Content, file.max)
		}
	}

	open, err := s.store.ListOpenCommitments(thread.ID)
	if err != nil {
		return startupContext{}, err
	}
	briefing.WriteString("\n\n## Open bot tasks\n")
	if len(open) == 0 {
		briefing.WriteString("No open tasks.\n")
	}
	budget := 3 << 10
	for _, task := range open {
		line := fmt.Sprintf("- #%d [%s] %s", task.ID, task.Status, task.Request)
		if task.Note != "" {
			line += " · " + task.Note
		}
		line = clip(line, 768)
		if len(line)+1 > budget {
			briefing.WriteString("Additional tasks are available through the selected chat agent.")
			break
		}
		budget -= len(line) + 1
		briefing.WriteString(line + "\n")
	}

	if s.memory.Enabled() {
		memory, err := memoryservice.ReadHorizons(s.memory.Root(), s.now())
		if err != nil {
			return startupContext{}, err
		}
		writeSection(&briefing, "Jaz long-term memory", memory.LongTerm, 2<<10)
		writeSection(&briefing, "Jaz short-term memory", memory.ShortTerm, 5<<10)
		writeSection(&briefing, "Jaz "+memory.TodayName, memory.Today, 5<<10)
	}
	conversation, err := s.store.LoadBotConversation(ctx, thread.ID, recentBotTurns)
	if err != nil {
		return startupContext{}, err
	}
	if tools := formatBotTools(conversation); tools != "" {
		fmt.Fprintf(&briefing, "\n\n## Recent agent tool activity\n%s", tools)
	}
	return startupContext{
		instructions: policy.String(),
		briefing:     briefing.String(),
		history:      recentBotHistory(conversation),
	}, nil
}

type conversationLine struct {
	at   time.Time
	role string
	text string
}

const (
	recentBotTurns     = 12
	recentBotTextBytes = 8 << 10
)

func recentBotHistory(conversation storage.BotConversation) []conversationLine {
	var lines []conversationLine
	spoken := make(map[[2]string]bool)
	for _, event := range conversation.Events {
		switch {
		case event.Voice != nil:
			voice := event.Voice
			if voice.Role == "user" {
				spoken[[2]string{voice.CallID, voice.Text}] = true
			}
			if voice.Role == "user" || voice.Role == "assistant" {
				lines = append(lines, conversationLine{voice.At, voice.Role, voice.Text})
			}
		case event.RoomMessage != nil:
			lines = append(lines, conversationLine{event.At, "assistant", event.RoomMessage.Text})
		}
	}
	for _, message := range conversation.Messages {
		if slices.ContainsFunc(message.Blocks, func(block storage.Block) bool {
			return block.Type == storage.BlockTypeVoiceContext && spoken[[2]string{block.ID, message.Content}]
		}) {
			continue
		}
		lines = append(lines, conversationLine{message.CreatedAt, "user", message.Content})
	}
	slices.SortStableFunc(lines, func(a, b conversationLine) int { return b.at.Compare(a.at) })
	budget := recentBotTextBytes
	out := lines[:0]
	for _, line := range lines {
		line.text = clip(strings.TrimSpace(line.text), min(budget, 3<<10))
		if line.text == "" {
			continue
		}
		out = append(out, line)
		budget -= len(line.text)
		if budget == 0 || len(out) == recentBotTurns {
			break
		}
	}
	slices.Reverse(out)
	return out
}

func formatBotTools(conversation storage.BotConversation) string {
	var lines []string
	seen := make(map[string]bool)
	budget := 1 << 10
	for _, tool := range conversation.ToolCalls {
		if seen[tool.ID] {
			continue
		}
		seen[tool.ID] = true
		line := clip(cmp.Or(tool.Title, tool.Kind, "tool"), 224) + ": " + clip(tool.Status, 30)
		if len(line)+1 > budget || len(lines) == 8 {
			break
		}
		lines = append(lines, line)
		budget -= len(line) + 1
	}
	slices.Reverse(lines)
	return strings.Join(lines, "\n")
}

func writeSection(out *strings.Builder, title, content string, max int) {
	if content != "" {
		fmt.Fprintf(out, "\n\n## %s\n%s", title, clip(content, max))
	}
}

func clip(text string, max int) string {
	if len(text) <= max {
		return text
	}
	for max > 0 && !utf8.RuneStart(text[max]) {
		max--
	}
	return text[:max]
}
