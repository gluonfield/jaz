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

func (s *Service) startupPrompt(ctx context.Context, sessionID, chatContext string) (string, error) {
	ordinary := fmt.Sprintf(voiceInstructions, "Jaz") + "\n\n" + chatContext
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
	var prompt strings.Builder
	fmt.Fprintf(&prompt, voiceInstructions, cmp.Or(thread.Title, "Jaz"))
	prompt.WriteString("\n\nUse the bot instructions for your role and responsibilities. Use the following tasks, memory, and history as background. Delegate new work, task changes and deeper memory lookups to the selected chat agent.")
	if thread.RuntimeRef != nil {
		fmt.Fprintf(&prompt, "\nSelected chat agent: %s. Model: %s. Status: %s.", thread.RuntimeRef.Agent, thread.Model, thread.Status)
	}
	if thread.RuntimeRef != nil && thread.RuntimeRef.Cwd != "" {
		for _, file := range []struct {
			kind instructions.Kind
			name string
			max  int
		}{
			{instructions.KindBots, "Bot instructions (BOTS.md)", 8 << 10},
			{instructions.KindMemory, "Bot memory (MEMORY.md)", 12 << 10},
		} {
			doc, err := s.instructions.Get(ctx, instructions.Key{Scope: instructions.ScopeBot, ScopeID: thread.ID, Kind: file.kind})
			if err != nil {
				return "", err
			}
			writeSection(&prompt, file.name, doc.Content, file.max)
		}
	}

	open, err := s.store.ListOpenCommitments(thread.ID)
	if err != nil {
		return "", err
	}
	prompt.WriteString("\n\n## Open bot tasks\n")
	if len(open) == 0 {
		prompt.WriteString("No open tasks.")
	}
	budget := 6 << 10
	for _, task := range open {
		line := fmt.Sprintf("- #%d [%s] %s", task.ID, task.Status, task.Request)
		if task.Note != "" {
			line += " · " + task.Note
		}
		line = clip(line, 768)
		if len(line)+1 > budget {
			prompt.WriteString("Additional tasks are available through the selected chat agent.")
			break
		}
		budget -= len(line) + 1
		prompt.WriteString(line + "\n")
	}

	if s.memory.Enabled() {
		memory, err := memoryservice.ReadHorizons(s.memory.Root(), s.now())
		if err != nil {
			return "", err
		}
		writeSection(&prompt, "Jaz long-term memory", memory.LongTerm, 6<<10)
		writeSection(&prompt, "Jaz short-term memory", memory.ShortTerm, 6<<10)
		writeSection(&prompt, "Jaz "+memory.TodayName, memory.Today, 8<<10)
	}
	conversation, err := s.store.LoadBotConversation(ctx, thread.ID, recentBotTurns)
	if err != nil {
		return "", err
	}
	writeSection(&prompt, "Recent bot conversation", formatBotHistory(conversation), 12<<10)
	writeSection(&prompt, "Recent agent tool activity", formatBotTools(conversation), 2<<10)
	return prompt.String(), nil
}

type conversationLine struct {
	at   time.Time
	text string
}

const recentBotTurns = 12

func formatBotHistory(conversation storage.BotConversation) string {
	var lines []conversationLine
	spoken := make(map[[2]string]bool)
	for _, event := range conversation.Events {
		switch {
		case event.Voice != nil:
			voice := event.Voice
			if voice.Role == "user" {
				spoken[[2]string{voice.CallID, voice.Text}] = true
			}
			lines = append(lines, conversationLine{voice.At, voice.Role + ": " + clip(voice.Text, 3<<10)})
		case event.RoomMessage != nil:
			lines = append(lines, conversationLine{event.At, "assistant: " + clip(event.RoomMessage.Text, 3<<10)})
		}
	}
	for _, message := range conversation.Messages {
		if slices.ContainsFunc(message.Blocks, func(block storage.Block) bool {
			return block.Type == storage.BlockTypeVoiceContext && spoken[[2]string{block.ID, message.Content}]
		}) {
			continue
		}
		lines = append(lines, conversationLine{message.CreatedAt, "user: " + clip(message.Content, 3<<10)})
	}
	slices.SortStableFunc(lines, func(a, b conversationLine) int { return b.at.Compare(a.at) })
	budget := 12 << 10
	var out []string
	for _, line := range lines[:min(recentBotTurns, len(lines))] {
		entry := clip(line.text, budget)
		out = append(out, entry)
		budget -= len(entry) + 1
		if budget <= 0 {
			break
		}
	}
	slices.Reverse(out)
	return strings.Join(out, "\n")
}

func formatBotTools(conversation storage.BotConversation) string {
	var lines []string
	seen := make(map[string]bool)
	for _, tool := range conversation.ToolCalls {
		if seen[tool.ID] {
			continue
		}
		seen[tool.ID] = true
		lines = append(lines, clip(cmp.Or(tool.Title, tool.Kind, "tool")+": "+tool.Status, 256))
		if len(lines) == 8 {
			break
		}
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
