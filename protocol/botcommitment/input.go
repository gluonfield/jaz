package botcommitment

import (
	"encoding/json"
	"errors"
	"strings"
	"time"
)

func ParseInput(tool string, raw json.RawMessage) (Change, error) {
	if raw == nil {
		raw = json.RawMessage("{}")
	}
	if err := validate(tool, raw); err != nil {
		return Change{}, err
	}
	var input struct {
		Change
		CheckAtText *string `json:"check_at"`
	}
	if err := json.Unmarshal(raw, &input); err != nil {
		return Change{}, err
	}
	c := input.Change
	c.Name = strings.TrimSpace(c.Name)
	c.Request = strings.TrimSpace(c.Request)
	c.Next = strings.TrimSpace(c.Next)
	c.Message = strings.TrimSpace(c.Message)
	if tool == "bot_task_update" && c.ID <= 0 {
		return Change{}, errors.New("task id must be positive")
	}
	// A missing check leaves the schedule untouched. An explicit empty check clears it.
	if input.CheckAtText != nil {
		var at time.Time
		if value := strings.TrimSpace(*input.CheckAtText); value != "" {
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
