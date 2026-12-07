package mcpdeferred

import (
	"encoding/json"

	"github.com/gluonfield/jaz/backend/internal/mcpschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var gatewayTools = json.RawMessage(`{"tools":[{"name":"search_tools","description":"Find available tools by describing what you want to do. Returns the original tool names, descriptions and complete input schemas. Use an empty query to browse; follow next_offset for more results. Discover a tool before calling it with call_tool. All tools remain available through this catalogue.","inputSchema":{"type":"object","properties":{"query":{"type":"string"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":10}},"additionalProperties":false},"annotations":{"readOnlyHint":true}},{"name":"call_tool","description":"Execute an available tool discovered with search_tools. Pass its exact name and arguments matching its input schema. The original server validates the call and applies its access rules.","inputSchema":{"type":"object","properties":{"name":{"type":"string"},"arguments":{"type":"object","additionalProperties":true}},"required":["name","arguments"],"additionalProperties":false}}]}`)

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
