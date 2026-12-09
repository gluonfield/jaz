package agent

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/tools"
	"github.com/gluonfield/jaz/backend/internal/toolsearch"
	"github.com/google/jsonschema-go/jsonschema"
)

const (
	toolSearchToolName     = "tool_search"
	toolSearchDefaultLimit = 8
	toolCallToolName       = "tool_call"
)

type toolExposure struct {
	broker      bool
	direct      []tools.Definition
	deferred    []loadableToolSpec
	deferredBy  map[string]loadableToolSpec
	exposed     map[string]bool
	pending     map[string]bool
	searchIndex toolsearch.Index
}

type loadableToolSpec struct {
	Type         string         `json:"type"`
	Name         string         `json:"name"`
	Description  string         `json:"description,omitempty"`
	Strict       bool           `json:"strict"`
	DeferLoading bool           `json:"defer_loading"`
	Parameters   map[string]any `json:"parameters,omitempty"`
}

type toolSearchOutput struct {
	Status    string             `json:"status"`
	Execution string             `json:"execution"`
	Tools     []loadableToolSpec `json:"tools"`
}

func newToolExposure(definitions []tools.Definition, messages []provider.Message, deferTool func(string) bool) (*toolExposure, error) {
	exposure := &toolExposure{
		broker:     deferTool != nil,
		deferredBy: map[string]loadableToolSpec{},
		exposed:    map[string]bool{},
		pending:    map[string]bool{},
	}
	var documents []toolsearch.Document
	for _, def := range definitions {
		name := tools.DefinitionName(def)
		if name == "" {
			exposure.direct = append(exposure.direct, def)
			continue
		}
		if name == toolSearchToolName || name == toolCallToolName {
			continue
		}
		if deferTool != nil && deferTool(name) {
			entry, err := searchableToolSpec(def)
			if err != nil {
				return nil, err
			}
			exposure.deferred = append(exposure.deferred, entry)
			exposure.deferredBy[name] = entry
			documents = append(documents, toolsearch.Document{Name: name, Description: entry.Description, Parameters: entry.Parameters})
			continue
		}
		exposure.direct = append(exposure.direct, def)
	}
	if exposure.broker {
		exposure.searchIndex = toolsearch.New(documents)
		exposure.direct = append(exposure.direct, toolSearchDefinition(), toolCallDefinition())
	}
	sort.SliceStable(exposure.direct, func(i, j int) bool {
		return tools.DefinitionName(exposure.direct[i]) < tools.DefinitionName(exposure.direct[j])
	})
	exposure.restoreSearchResults(messages)
	return exposure, nil
}

func (e *toolExposure) isDeferred(name string) bool {
	_, ok := e.deferredBy[name]
	return ok
}

func (e *toolExposure) isExposed(name string) bool {
	return e.exposed[name]
}

func (e *toolExposure) executeSearch(call provider.ToolCall) tools.Result {
	inputs, err := toolCallInputs(call)
	if err != nil {
		return tools.Result{Content: marshalToolError(err.Error())}
	}
	query := strings.TrimSpace(tools.StringInput(inputs, "query"))
	if query == "" {
		return tools.Result{Content: marshalToolError("query must not be empty")}
	}
	limit := tools.IntInput(inputs, "limit", toolSearchDefaultLimit)
	if limit <= 0 {
		return tools.Result{Content: marshalToolError("limit must be greater than zero")}
	}
	ranked := e.searchIndex.Rank(query)
	results := ranked[:min(limit, len(ranked))]
	outputs := make([]loadableToolSpec, 0, len(results))
	for _, position := range results {
		result := e.deferred[position]
		e.pending[result.Name] = true
		outputs = append(outputs, result)
	}
	content, err := json.Marshal(toolSearchOutput{Status: "completed", Execution: "client", Tools: outputs})
	if err != nil {
		return tools.Result{Content: marshalToolError(err.Error())}
	}
	return tools.Result{Content: string(content)}
}

func (e *toolExposure) restoreSearchResults(messages []provider.Message) {
	toolCalls := map[string]string{}
	for _, msg := range messages {
		switch provider.MessageRole(msg) {
		case "assistant":
			for _, call := range provider.MessageToolCalls(msg) {
				toolCalls[provider.ToolCallID(call)] = provider.ToolCallName(call)
			}
		case "tool":
			if toolCalls[provider.MessageToolCallID(msg)] == toolSearchToolName {
				e.exposeSearchOutput(provider.MessageContent(msg))
			}
		}
	}
}

func (e *toolExposure) exposeSearchOutput(content string) {
	var output toolSearchOutput
	if err := json.Unmarshal([]byte(content), &output); err != nil || output.Status != "completed" {
		return
	}
	for _, tool := range output.Tools {
		if current, ok := e.deferredBy[tool.Name]; ok && current.matches(tool) {
			e.exposed[tool.Name] = true
		}
	}
}

func (e *toolExposure) commitSearchResults() {
	for name := range e.pending {
		e.exposed[name] = true
		delete(e.pending, name)
	}
}

func searchableToolSpec(def tools.Definition) (loadableToolSpec, error) {
	fn := def.GetFunction()
	if fn == nil || fn.Name == "" {
		return loadableToolSpec{}, fmt.Errorf("deferred tool %q is not a named function tool", tools.DefinitionName(def))
	}
	return loadableToolSpec{
		Type:         "function",
		Name:         fn.Name,
		Description:  fn.Description.Or(""),
		Strict:       fn.Strict.Or(false),
		DeferLoading: true,
		Parameters:   map[string]any(fn.Parameters),
	}, nil
}

func (spec loadableToolSpec) matches(other loadableToolSpec) bool {
	left, leftErr := json.Marshal(spec)
	right, rightErr := json.Marshal(other)
	return leftErr == nil && rightErr == nil && bytes.Equal(left, right)
}

func (spec loadableToolSpec) validateArguments(inputs map[string]any) error {
	if len(spec.Parameters) == 0 {
		return nil
	}
	data, err := json.Marshal(spec.Parameters)
	if err != nil {
		return err
	}
	var schema jsonschema.Schema
	if err := json.Unmarshal(data, &schema); err != nil {
		return fmt.Errorf("decode tool schema: %w", err)
	}
	resolved, err := schema.Resolve(nil)
	if err != nil {
		return fmt.Errorf("resolve tool schema: %w", err)
	}
	return resolved.Validate(inputs)
}

func toolSearchDefinition() tools.Definition {
	description := fmt.Sprintf(`# Tool discovery

Searches deferred tool names, descriptions and argument schemas. Call a discovered tool through tool_call with its exact name and arguments.

You have access to tools from the following sources:
- MCP: user-connected MCP servers.
Some of the tools may not have been provided to you upfront, and you should use this tool (%s) to search for the required tools. For MCP tool discovery, always use %s instead of list_mcp_resources or list_mcp_resource_templates.`, toolSearchToolName, toolSearchToolName)
	return tools.Function(toolSearchToolName, description, false, tools.ObjectSchema(map[string]any{
		"query": tools.StringSchema("Search query for deferred tools."),
		"limit": tools.NumberSchema(fmt.Sprintf("Maximum number of tools to return. Defaults to %d.", toolSearchDefaultLimit)),
	}, []string{"query"}))
}

func toolCallDefinition() tools.Definition {
	return tools.Function(toolCallToolName, "Execute a tool discovered with tool_search.", false, tools.ObjectSchema(map[string]any{
		"name":      tools.StringSchema("Exact name returned by tool_search."),
		"arguments": map[string]any{"type": "object", "additionalProperties": true},
	}, []string{"name", "arguments"}))
}

func (e *toolExposure) allows(name string) bool {
	if e.isDeferred(name) {
		return e.isExposed(name)
	}
	for _, definition := range e.direct {
		if tools.DefinitionName(definition) == name && name != toolCallToolName && name != toolSearchToolName {
			return true
		}
	}
	return false
}
