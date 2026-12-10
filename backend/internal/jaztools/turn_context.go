package jaztools

import (
	"context"
	"fmt"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/prompt"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func (s *Service) turnContext(_ context.Context, req *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, struct{}, error) {
	id := mcpsession.SessionID(req)
	if id == "" {
		return nil, struct{}{}, fmt.Errorf("turn context requires a Jaz thread")
	}
	session, err := s.sessions.LoadSession(id)
	if err != nil {
		return nil, struct{}{}, err
	}
	var sections prompt.Sections
	if turn := session.Turn; turn != nil {
		if turn.Prompt != nil && turn.Prompt.Input != nil {
			sections = append(sections, turn.Prompt.Input.Context...)
		}
		for _, inputs := range [][]storage.TurnPrompt{turn.AdmittedSteers, turn.Steers} {
			for _, input := range inputs {
				if input.Input != nil {
					sections = append(sections, input.Input.Context...)
				}
			}
		}
	}
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: sections.Text()}}}, struct{}{}, nil
}
