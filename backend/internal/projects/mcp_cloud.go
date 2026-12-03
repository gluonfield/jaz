package projects

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/wins/jaz/backend/internal/storage"
)

func callCloudProjectTool[T any](ctx context.Context, cloud Cloud, session storage.Session, name string, in any) (T, error) {
	var out T
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params":  map[string]any{"name": name, "arguments": in},
	})
	if err != nil {
		return out, err
	}
	raw, _, err := cloud.CallMCP(ctx, session, body, true)
	if err != nil {
		return out, err
	}
	var reply struct {
		Result struct {
			StructuredContent json.RawMessage `json:"structuredContent"`
		} `json:"result"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return out, err
	}
	if reply.Error != nil {
		return out, errors.New(reply.Error.Message)
	}
	err = json.Unmarshal(reply.Result.StructuredContent, &out)
	return out, err
}
