package protocol

import (
	"fmt"
	"slices"
	"strings"
)

type AskUserInput struct {
	Task      int64          `json:"task,omitempty"`
	Questions []UserQuestion `json:"questions"`
}

type UserQuestion struct {
	ID          string   `json:"id"`
	Question    string   `json:"question"`
	Options     []string `json:"options,omitempty"`
	MultiSelect bool     `json:"multi_select,omitempty"`
}

type InteractiveAnswerValue struct {
	Answers []string `json:"answers"`
}

func (input AskUserInput) Permission(session, id string) (ACPPermission, error) {
	if input.Task < 0 {
		return ACPPermission{}, fmt.Errorf("invalid task id")
	}
	if len(input.Questions) == 0 {
		return ACPPermission{}, fmt.Errorf("at least one question is required")
	}
	questions := make([]ACPQuestion, 0, len(input.Questions))
	seen := make(map[string]bool, len(input.Questions))
	for _, question := range input.Questions {
		id := strings.TrimSpace(question.ID)
		text := strings.TrimSpace(question.Question)
		if id == "" || text == "" || seen[id] {
			return ACPPermission{}, fmt.Errorf("questions require unique nonempty ids and nonempty text")
		}
		seen[id] = true
		if question.MultiSelect && len(question.Options) == 0 {
			return ACPPermission{}, fmt.Errorf("question %s requires options for multiple selection", id)
		}
		options := make([]ACPQuestionOption, 0, len(question.Options))
		for _, label := range question.Options {
			option := ACPQuestionOption{Label: strings.TrimSpace(label)}
			if option.Label == "" || slices.Contains(options, option) {
				return ACPPermission{}, fmt.Errorf("question %s requires unique nonempty options", id)
			}
			options = append(options, option)
		}
		questions = append(questions, ACPQuestion{
			ID: id, Question: text, IsOther: true, Options: options, MultiSelect: question.MultiSelect,
		})
	}
	return ACPPermission{ID: id, SessionID: session, Title: "Questions", Questions: questions, Status: "pending"}, nil
}

func TrimmedAnswers(values []string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func QuestionAnswers(questions []ACPQuestion, answers map[string]InteractiveAnswerValue) (map[string]InteractiveAnswerValue, error) {
	byID := make(map[string]ACPQuestion, len(questions))
	for _, question := range questions {
		byID[question.ID] = question
	}
	normalized := make(map[string]InteractiveAnswerValue, len(answers))
	for id, answer := range answers {
		question, exists := byID[id]
		if !exists {
			return nil, fmt.Errorf("unknown question: %s", id)
		}
		values := TrimmedAnswers(answer.Answers)
		if len(values) == 0 {
			continue
		}
		if !question.MultiSelect && len(values) != 1 {
			return nil, fmt.Errorf("question %s requires one answer", id)
		}
		normalized[id] = InteractiveAnswerValue{Answers: values}
	}
	return normalized, nil
}

func (question *ACPPermission) Answer(input map[string]InteractiveAnswerValue) (string, error) {
	if input == nil || len(question.Questions) == 0 || (question.Status == "selected" || question.Status == "cancelled") {
		return "", fmt.Errorf("question is no longer open: %s", question.ID)
	}
	answers, err := QuestionAnswers(question.Questions, input)
	if err != nil {
		return "", err
	}
	var text strings.Builder
	text.WriteString("Answers to your questions:\n")
	question.Answers = make(map[string][]string, len(question.Questions))
	for _, field := range question.Questions {
		values := answers[field.ID].Answers
		question.Answers[field.ID] = values
		text.WriteString("\n" + field.Question + "\n")
		if len(values) == 0 {
			text.WriteString("Skipped.\n")
		} else {
			text.WriteString(strings.Join(values, "\n") + "\n")
		}
	}
	question.Status = "selected"
	question.SelectedOptionID = "answered"
	return text.String(), nil
}

// BotQuestions preserves the event sequence used by the task. Answered
// forms stay visible only while the bot processes that specific answer.
func BotQuestions(events []Event, owner string, linked map[int64]bool) []Event {
	responses := make(map[string]*ACPPermission)
	for _, event := range events {
		if p := event.Permission; p != nil && event.Type == "permission_response" && (p.Status == "selected" || p.Status == "cancelled") {
			responses[p.ID] = p
		}
	}
	var forms []Event
	for _, event := range events {
		p := event.Permission
		if event.Type != "permission_request" || p == nil || (p.SessionID != "" && p.SessionID != owner) || len(p.Questions) == 0 || p.Status == "selected" || p.Status == "cancelled" {
			continue
		}
		if response := responses[p.ID]; response != nil {
			if !linked[event.Seq] {
				continue
			}
			resolved := *p
			resolved.Status = response.Status
			resolved.Answers = response.Answers
			resolved.Origin = response.Origin
			event.Permission = &resolved
		}
		forms = append(forms, event)
	}
	return forms
}

func (p ACPPermission) ChatAnswer() ACPPermission {
	return ACPPermission{ID: p.ID, SessionID: p.SessionID, Status: "selected", SelectedOptionID: "answered", Origin: "chat"}
}
