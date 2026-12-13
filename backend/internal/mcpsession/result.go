package mcpsession

import "encoding/json"

// TakeResultMeta consumes one host-only field from a direct MCP result or a
// JSON-RPC/ACP result envelope. Unrelated responses keep their exact wire bytes.
func TakeResultMeta[T any](raw json.RawMessage, key string) (json.RawMessage, *T, error) {
	var envelope, result, meta map[string]json.RawMessage
	if json.Unmarshal(raw, &envelope) != nil {
		return raw, nil, nil
	}
	body, wrapped := envelope["result"]
	if wrapped {
		if json.Unmarshal(body, &result) != nil {
			return raw, nil, nil
		}
	} else {
		result = envelope
	}
	if json.Unmarshal(result["_meta"], &meta) != nil || meta[key] == nil {
		return raw, nil, nil
	}
	var value *T
	if err := json.Unmarshal(meta[key], &value); err != nil {
		return nil, nil, err
	}
	delete(meta, key)
	if len(meta) == 0 {
		delete(result, "_meta")
	} else {
		result["_meta"], _ = json.Marshal(meta)
	}
	if wrapped {
		envelope["result"], _ = json.Marshal(result)
	}
	data, err := json.Marshal(envelope)
	return data, value, err
}
