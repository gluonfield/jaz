package mcpapp

import "encoding/json"

// ModelResult strips private MCP metadata at the result, content and embedded
// resource boundaries. Keys inside structuredContent belong to the application.
func ModelResult(raw json.RawMessage) json.RawMessage {
	var result map[string]json.RawMessage
	if json.Unmarshal(raw, &result) != nil {
		return raw
	}
	_, changed := result["_meta"]
	delete(result, "_meta")
	var blocks []json.RawMessage
	if json.Unmarshal(result["content"], &blocks) == nil {
		edited := false
		for i, data := range blocks {
			var block map[string]json.RawMessage
			if json.Unmarshal(data, &block) != nil {
				continue
			}
			_, private := block["_meta"]
			var resource map[string]json.RawMessage
			if json.Unmarshal(block["resource"], &resource) == nil && resource["_meta"] != nil {
				delete(resource, "_meta")
				block["resource"], _ = json.Marshal(resource)
				private = true
			}
			if private {
				delete(block, "_meta")
				blocks[i], _ = json.Marshal(block)
				edited = true
			}
		}
		if edited {
			result["content"], _ = json.Marshal(blocks)
			changed = true
		}
	}
	if !changed {
		return raw
	}
	encoded, _ := json.Marshal(result)
	return encoded
}
