package mcpdeferred

import (
	"encoding/json"

	"github.com/gluonfield/jaz/backend/internal/mcpschema"
	"github.com/gluonfield/jaz/protocol"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var gatewayTools = gatewayToolList()

func gatewayToolList() json.RawMessage {
	tools := protocol.BuiltinTools()
	data, err := json.Marshal(struct {
		Tools []protocol.BuiltinTool `json:"tools"`
	}{[]protocol.BuiltinTool{tools[protocol.ToolSearchTools], tools[protocol.ToolCallTool]}})
	if err != nil {
		panic(err)
	}
	return data
}

var geminiGatewayTools = projectGatewayTools()

func projectGatewayTools() json.RawMessage {
	var list mcp.ListToolsResult
	if err := json.Unmarshal(gatewayTools, &list); err != nil {
		panic(err)
	}
	for i, tool := range list.Tools {
		projected, err := mcpschema.GeminiTool(tool)
		if err != nil {
			panic(err)
		}
		list.Tools[i] = projected
	}
	data, err := json.Marshal(&list)
	if err != nil {
		panic(err)
	}
	return data
}
