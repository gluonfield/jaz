package botcommitment

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/protocol"
)

// Task tools have closed, flat inputs. Read their fields and constraints
// from the same declarations that the hosts advertise.
type inputSchema struct {
	Required   []string
	Properties map[string]property
}

type property struct {
	Type  string
	Enum  []string
	Items *property
}

var inputs = func() map[string]inputSchema {
	schemas := make(map[string]inputSchema)
	for name, tool := range protocol.BuiltinTools() {
		if !strings.HasPrefix(name, "bot_task_") {
			continue
		}
		var schema inputSchema
		if err := json.Unmarshal(tool.InputSchema, &schema); err != nil {
			panic(err)
		}
		schemas[name] = schema
	}
	return schemas
}()

func validate(tool string, raw json.RawMessage) error {
	schema, ok := inputs[tool]
	if !ok {
		return fmt.Errorf("unknown task tool %q", tool)
	}
	fields := make(map[string]json.RawMessage)
	if len(raw) > 0 && (json.Unmarshal(raw, &fields) != nil || fields == nil) {
		return fmt.Errorf("%s arguments must be an object", tool)
	}
	for _, name := range schema.Required {
		if fields[name] == nil {
			return fmt.Errorf("%s requires %s", tool, name)
		}
	}
	for name, value := range fields {
		rule, ok := schema.Properties[name]
		if !ok {
			return fmt.Errorf("%s does not accept %q. Omit this field", tool, name)
		}
		if err := rule.check(name, value); err != nil {
			return err
		}
	}
	return nil
}

func (p property) check(name string, value json.RawMessage) error {
	switch p.Type {
	case "string":
		var s *string
		if json.Unmarshal(value, &s) != nil || s == nil {
			return fmt.Errorf("%s must be a string", name)
		}
		if len(p.Enum) > 0 && !slices.Contains(p.Enum, *s) {
			return fmt.Errorf("%s must be one of %s", name, strings.Join(p.Enum, ", "))
		}
	case "integer":
		var n *int64
		if json.Unmarshal(value, &n) != nil || n == nil {
			return fmt.Errorf("%s must be an integer", name)
		}
	case "array":
		var items []json.RawMessage
		if json.Unmarshal(value, &items) != nil || items == nil {
			return fmt.Errorf("%s must be an array", name)
		}
		for i, item := range items {
			if err := p.Items.check(fmt.Sprintf("%s[%d]", name, i), item); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("unsupported task input type %q", p.Type)
	}
	return nil
}
