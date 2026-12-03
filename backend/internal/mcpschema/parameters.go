package mcpschema

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	Header = "X-Jaz-Tool-Schema"
	Gemini = "gemini"
)

// GeminiParameters projects selected tool declarations on request. MCP calls
// are still validated against the schemas registered with the SDK.
func GeminiParameters(include func(string) bool) mcp.Middleware {
	return func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			result, err := next(ctx, method, req)
			list, ok := result.(*mcp.ListToolsResult)
			extra := req.GetExtra()
			if err != nil || !ok || extra == nil || extra.Header.Get(Header) != Gemini {
				return result, err
			}
			for i, tool := range list.Tools {
				if include != nil && !include(tool.Name) {
					continue
				}
				advertised, err := GeminiTool(tool)
				if err != nil {
					return nil, err
				}
				list.Tools[i] = advertised
			}
			return list, nil
		}
	}
}

func GeminiTool(tool *mcp.Tool) (*mcp.Tool, error) {
	schema, err := cloneParameters(tool.InputSchema)
	if err != nil {
		return nil, fmt.Errorf("read %s parameters: %w", tool.Name, err)
	}
	project(schema)
	advertised := *tool
	advertised.InputSchema = schema
	return &advertised, nil
}

func cloneParameters(input any) (*jsonschema.Schema, error) {
	if schema, ok := input.(*jsonschema.Schema); ok {
		return schema.CloneSchemas(), nil
	}
	data, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	var schema jsonschema.Schema
	return &schema, json.Unmarshal(data, &schema)
}

func project(schema *jsonschema.Schema) {
	schema.AdditionalProperties = nil
	if types := schema.Types; len(types) == 2 {
		for i, typ := range types {
			if typ == "null" {
				schema.Type, schema.Types = types[1-i], nil
				extra := make(map[string]any, len(schema.Extra)+1)
				maps.Copy(extra, schema.Extra)
				extra["nullable"] = true
				schema.Extra = extra
				break
			}
		}
	}
	if schema.Items != nil {
		project(schema.Items)
	}
	for _, property := range schema.Properties {
		project(property)
	}
	for _, branch := range schema.AnyOf {
		project(branch)
	}
}
