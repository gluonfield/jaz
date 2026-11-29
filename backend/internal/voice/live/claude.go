package live

import (
	"context"
	"fmt"
)

type ClaudeStart struct {
	SDP     string `json:"sdp"`
	Context string `json:"context"`
	Voice   string `json:"voice"`
}

type ClaudeCommand struct {
	Type      string       `json:"type"`
	ID        string       `json:"id,omitempty"`
	Options   *ClaudeStart `json:"options,omitempty"`
	Data      string       `json:"data,omitempty"`
	ToolUseID string       `json:"toolUseId,omitempty"`
	Text      string       `json:"text"`
	IsError   bool         `json:"isError"`
}

type ClaudeStatus struct {
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
}

func (s *Service) PrepareClaude(ctx context.Context, sdp, chatContext, sessionID string) (ClaudeStart, error) {
	startup, err := s.prepare(ctx, sdp, chatContext, sessionID)
	if err != nil {
		return ClaudeStart{}, err
	}
	status, err := s.activeSettings()
	if err != nil {
		return ClaudeStart{}, err
	}
	if status.Provider != ProviderClaude {
		return ClaudeStart{}, fmt.Errorf("%w: voice provider changed; start voice again", ErrInput)
	}
	return ClaudeStart{
		SDP:     sdp,
		Context: startup.prompt(),
		Voice:   status.Voice,
	}, nil
}
