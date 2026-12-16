package protocol

import (
	_ "embed"
	"encoding/json"
)

const (
	ToolShowMap        = "show_map"
	ToolSearchTools    = "search_tools"
	ToolCallTool       = "call_tool"
	ToolMemorySearch   = "memory_search"
	ToolMemoryPage     = "memory_get_page"
	ToolPluginsSearch  = "plugins_search"
	ToolShowWidget     = "show_widget"
	ToolWidgetGuide    = "widget_guide"
	ToolCreateArtifact = "create_artifact"
)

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
