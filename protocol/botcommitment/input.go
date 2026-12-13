package botcommitment

import (
	"errors"
	"strings"
	"time"
)

// Input is the tool contract. Only edits interpret an empty check or list as a clear.
type Input struct {
	ID               int64   `json:"id"`
	Name             string  `json:"name"`
	Request          string  `json:"request"`
	Next             string  `json:"next"`
	Status           string  `json:"status"`
	Message          string  `json:"message"`
	DependsOn        []int64 `json:"depends_on"`
	AnsweredQuestion int64   `json:"answered_question"`
	CheckAt          *string `json:"check_at"`
}

func (in Input) Change(tool string) (Change, error) {
	c := Change{Name: strings.TrimSpace(in.Name), Request: strings.TrimSpace(in.Request), Next: strings.TrimSpace(in.Next)}
	if tool == "bot_task_create" {
		return c, nil
	}
	if tool != "bot_task_update" || in.ID <= 0 {
		return Change{}, errors.New("task id must be positive")
	}
	c.ID, c.Status, c.Message = in.ID, in.Status, strings.TrimSpace(in.Message)
	c.DependsOn, c.AnsweredQuestion = in.DependsOn, in.AnsweredQuestion
	if in.CheckAt != nil {
		var at time.Time
		if value := strings.TrimSpace(*in.CheckAt); value != "" {
			parsed, err := time.Parse(time.RFC3339, value)
			if err != nil {
				return Change{}, errors.New("check_at must be RFC3339 or empty to clear")
			}
			at = parsed
		}
		c.CheckAt = &at
	}
	return c, nil
}
