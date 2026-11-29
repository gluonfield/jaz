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
	"github.com/wins/jaz/backend/internal/storage"
)

const (
	maxStartupContextBytes = 2500
	maxBotRoleBytes        = 600
	maxActiveTasks         = 5
	maxActiveTasksBytes    = 400
	recentBotTurns         = 8
	maxRecentHistoryBytes  = 1200
	maxTurnSnippetBytes    = 220
)

type startupContext struct {
	instructions string
	briefing     string
}

func (c startupContext) prompt() string {
	if c.briefing == "" {
		return c.instructions
	}
	return c.instructions + "\n\n" + c.briefing
}

func (s *Service) startupContext(ctx context.Context, sessionID, chatContext string) (startupContext, error) {
	ordinary := startupContext{instructions: fmt.Sprintf(voiceInstructions, "Jaz")}
	if chatContext != "" {
		ordinary.instructions += "\n\n" + chatContext
	}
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

	var role string
	if thread.RuntimeRef != nil && thread.RuntimeRef.Cwd != "" && s.instructions != nil {
		doc, err := s.instructions.Get(ctx, instructions.Key{Scope: instructions.ScopeBot, ScopeID: thread.ID, Kind: instructions.KindBots})
		if err != nil {
			return startupContext{}, err
		}
		role = strings.TrimSpace(doc.Content)
	}
	open, err := s.store.ListOpenCommitments(thread.ID)
	if err != nil {
		return startupContext{}, err
	}
	conversation, err := s.store.LoadBotConversation(ctx, thread.ID, recentBotTurns)
	if err != nil {
		return startupContext{}, err
	}
	return startupContext{
		instructions: fmt.Sprintf(voiceInstructions, name),
		briefing:     buildStartupContext(name, thread, role, open, conversation),
	}, nil
}

func buildStartupContext(name string, thread storage.Session, role string, open []storage.Commitment, conversation storage.BotConversation) string {
	const closeTag = "\n</startup_context>"
	var out strings.Builder
	fmt.Fprintf(&out, "<startup_context>\nYou are %s, on a live voice call in Jaz. Never identify yourself as ChatGPT, Codex, or OpenAI.\n\n## Call Boundary\nA brand-new voice call just started. Everything below is passive background only.\n- Stay silent on connect until the caller speaks.\n- Never continue, reply to, or apologize for any prior message or previous call unless the caller brings it up.", name)

	remaining := func() int {
		return max(0, maxStartupContextBytes-out.Len()-len(closeTag))
	}

	var roleBlock strings.Builder
	if thread.RuntimeRef != nil {
		fmt.Fprintf(&roleBlock, "Selected chat agent: %s. Model: %s. Status: %s.", thread.RuntimeRef.Agent, thread.Model, thread.Status)
	}
	if role != "" {
		if roleBlock.Len() > 0 {
			roleBlock.WriteByte('\n')
		}
		roleBlock.WriteString(role)
	}
	appendBoundedSection(&out, "Bot Role", roleBlock.String(), min(maxBotRoleBytes, remaining()))

	if len(open) > 0 {
		var tasks strings.Builder
		budget := min(maxActiveTasksBytes, remaining())
		for i, task := range open {
			if i == maxActiveTasks {
				break
			}
			line := fmt.Sprintf("- #%d [%s] %s", task.ID, task.Status, strings.TrimSpace(task.Request))
			if note := strings.TrimSpace(task.Note); note != "" {
				line += " · " + note
			}
			line = clip(line, 160)
			if tasks.Len() > 0 {
				if tasks.Len()+1+len(line) > budget {
					break
				}
				tasks.WriteByte('\n')
			} else if len(line) > budget {
				line = clip(line, budget)
			}
			tasks.WriteString(line)
		}
		appendBoundedSection(&out, "Active Tasks", tasks.String(), remaining())
	}

	if history := formatRecentBotHistory(conversation, name, min(maxRecentHistoryBytes, remaining())); history != "" {
		appendBoundedSection(&out, "Recent Conversation Background (Passive Reference Only)", history, remaining())
	}

	if out.Len()+len(closeTag) > maxStartupContextBytes {
		return clip(out.String(), maxStartupContextBytes-len(closeTag)) + closeTag
	}
	out.WriteString(closeTag)
	return out.String()
}

type conversationLine struct {
	at     time.Time
	source string
	role   string
	text   string
}

func formatRecentBotHistory(conversation storage.BotConversation, botName string, budget int) string {
	lines := recentBotHistory(conversation)
	if len(lines) == 0 || budget <= 0 {
		return ""
	}
	formatted := make([]string, 0, len(lines))
	used := 0
	for i := len(lines) - 1; i >= 0; i-- {
		line := lines[i]
		speaker := "User"
		if line.role == "assistant" {
			speaker = botName
		}
		prefix := "[" + line.source
		if !line.at.IsZero() {
			prefix += ", " + line.at.UTC().Format("15:04")
		}
		prefix += "] " + speaker + ": "
		entry := prefix + clip(collapseWhitespace(line.text), maxTurnSnippetBytes)
		needed := len(entry)
		if len(formatted) > 0 {
			needed++
		}
		if used+needed > budget {
			break
		}
		formatted = append(formatted, entry)
		used += needed
	}
	slices.Reverse(formatted)
	return strings.Join(formatted, "\n")
}

func recentBotHistory(conversation storage.BotConversation) []conversationLine {
	var lines []conversationLine
	spoken := make(map[[2]string]bool)
	seenVoice := make(map[string]bool)
	for _, event := range conversation.Events {
		switch {
		case event.Voice != nil:
			voice := event.Voice
			key := event.ProjectionKey
			if key == "" && voice.CallID != "" && voice.ID != "" {
				key = voice.CallID + ":" + voice.ID
			}
			if key != "" {
				if seenVoice[key] {
					continue
				}
				seenVoice[key] = true
			}
			text := collapseWhitespace(voice.Text)
			if text == "" {
				continue
			}
			if voice.Role == "user" {
				spoken[[2]string{voice.CallID, strings.ToLower(text)}] = true
			}
			if voice.Role == "user" || voice.Role == "assistant" {
				lines = append(lines, conversationLine{at: voice.At, source: "Prior call", role: voice.Role, text: text})
			}
		case event.RoomMessage != nil:
			if text := collapseWhitespace(event.RoomMessage.Text); text != "" {
				lines = append(lines, conversationLine{at: event.At, source: "Prior text", role: "assistant", text: text})
			}
		}
	}
	for _, message := range conversation.Messages {
		text := collapseWhitespace(message.Content)
		if text == "" {
			continue
		}
		norm := strings.ToLower(text)
		if slices.ContainsFunc(message.Blocks, func(block storage.Block) bool {
			return block.Type == storage.BlockTypeVoiceContext && spoken[[2]string{block.ID, norm}]
		}) {
			continue
		}
		lines = append(lines, conversationLine{at: message.CreatedAt, source: "Prior text", role: "user", text: text})
	}
	slices.SortStableFunc(lines, func(a, b conversationLine) int { return b.at.Compare(a.at) })
	out := lines[:0]
	for _, line := range lines {
		if len(out) > 0 && out[len(out)-1].role == line.role && strings.EqualFold(out[len(out)-1].text, line.text) {
			continue
		}
		out = append(out, line)
		if len(out) == recentBotTurns {
			break
		}
	}
	slices.Reverse(out)
	return out
}

func appendBoundedSection(out *strings.Builder, title, content string, max int) {
	content = strings.TrimSpace(content)
	if content == "" {
		return
	}
	header := "\n\n## " + title + "\n"
	if max <= len(header) {
		return
	}
	out.WriteString(header)
	out.WriteString(clip(content, max-len(header)))
}

func collapseWhitespace(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

func clip(text string, max int) string {
	if max <= 0 {
		return ""
	}
	if len(text) <= max {
		return text
	}
	for max > 0 && !utf8.RuneStart(text[max]) {
		max--
	}
	return text[:max]
}
