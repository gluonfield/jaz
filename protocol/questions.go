package protocol

import (
	"fmt"
	"slices"
	"strings"
)

type AskUserInput struct {
	WorkerThreadID string         `json:"worker_thread_id,omitempty"`
	Task           int64          `json:"task,omitempty"`
	Questions      []UserQuestion `json:"questions"`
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
	if input.Task < 0 || input.Task == 0 && input.WorkerThreadID != "" {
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
	return ACPPermission{ID: id, SessionID: session, WorkerThreadID: input.WorkerThreadID, Title: "Questions", Questions: questions, Status: "pending"}, nil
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
	if input == nil || !question.QuestionOpen() {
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

func (p ACPPermission) QuestionOpen() bool {
	return len(p.Questions) > 0 && p.Status != "selected" && p.Status != "cancelled"
}

// QuestionEvents joins responses to their original requests in transcript order.
// Keep request sequences and fields intact even for a response with no questions.
func QuestionEvents(events []Event) []Event {
	var forms []Event
	requests := make(map[string]*ACPPermission)
	for _, event := range events {
		p := event.Permission
		if p == nil {
			continue
		}
		switch event.Type {
		case "permission_request":
			if len(p.Questions) == 0 {
				continue
			}
			request := *p
			requests[p.ID] = &request
			event.Permission = &request
			forms = append(forms, event)
		case "permission_response":
			request := requests[p.ID]
			if request != nil && (p.Status == "selected" || p.Status == "cancelled") {
				request.Status = p.Status
				request.Origin = p.Origin
				request.Answers = p.Answers
				request.SelectedOptionID = p.SelectedOptionID
			}
		}
	}
	return forms
}

// Keep an answered task form visible until the bot processes its answer.
func BotQuestions(events []Event, owner string, linked map[int64]bool) []Event {
	return slices.DeleteFunc(QuestionEvents(events), func(event Event) bool {
		p := event.Permission
		return p.SessionID != "" && p.SessionID != owner || !p.QuestionOpen() && !linked[event.Seq]
	})
}

// TaskQuestionResponse retires a form when its task moves on without form submission.
func TaskQuestionResponse(session, id string, answered bool) ACPPermission {
	p := ACPPermission{ID: id, SessionID: session, Status: "cancelled", Origin: "task"}
	if answered {
		p.Status = "selected"
		p.SelectedOptionID = "answered"
		p.Origin = "chat"
	}
	return p
}
