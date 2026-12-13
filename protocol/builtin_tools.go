package protocol

import (
	_ "embed"
	"encoding/json"
)

const (
	ToolShowMap       = "show_map"
	ToolSearchTools   = "search_tools"
	ToolCallTool      = "call_tool"
	ToolMemorySearch  = "memory_search"
	ToolMemoryPage    = "memory_get_page"
	ToolPluginsSearch = "plugins_search"
)

const ShowMapDescription = "Shows places on an interactive map in the user's chat, with an Open in Maps menu on each card for Google Maps or Apple Maps. Use it whenever an answer recommends, compares or locates real places. Give each place a full street address with city and country. Supply latitude and longitude together only from a source. Otherwise omit both or set both to null for geocoding. Never use zero as a placeholder. For the exact origin (0,0), omit the address. To correct a map, call again with the same title in the same turn to replace it. Do not draw maps with show_artifact."

type BuiltinTool struct {
	Name        string           `json:"name"`
	Description string           `json:"description"`
	InputSchema json.RawMessage  `json:"inputSchema"`
	Annotations *ToolAnnotations `json:"annotations,omitempty"`
}

type ToolAnnotations struct {
	ReadOnlyHint bool `json:"readOnlyHint"`
}

//go:embed builtin-tools.json
var builtinToolsJSON []byte

func BuiltinTools() map[string]BuiltinTool {
	var tools map[string]BuiltinTool
	if err := json.Unmarshal(builtinToolsJSON, &tools); err != nil {
		panic(err)
	}
	for name, tool := range tools {
		tool.Name = name
		tools[name] = tool
	}
	return tools
}
