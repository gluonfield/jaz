package botcommitment

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/gluonfield/jaz/protocol"
)

// Task tools have closed, flat inputs. Read their fields and constraints
// from the same declarations that the hosts advertise.
type inputSchema struct {
	Required   []string
	Properties map[string]property
}

type property struct {
	Type      string
	Enum      []string
	MaxLength int
	Items     *property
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
	var fields map[string]any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if decoder.Decode(&fields) != nil || fields == nil {
		return fmt.Errorf("%s arguments must be an object", tool)
	}
	for _, name := range schema.Required {
		if _, ok := fields[name]; !ok {
			return fmt.Errorf("%s requires %s", tool, name)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(fields)) {
		rule, ok := schema.Properties[name]
		if !ok {
			return fmt.Errorf("%s does not accept %q. Omit this field", tool, name)
		}
		if err := rule.check(name, fields[name]); err != nil {
			return err
		}
	}
	return nil
}

func (p property) check(name string, value any) error {
	switch p.Type {
	case "string":
		text, ok := value.(string)
		if !ok {
			return fmt.Errorf("%s must be a string", name)
		}
		if len(p.Enum) > 0 && !slices.Contains(p.Enum, text) {
			return fmt.Errorf("%s must be one of %s", name, strings.Join(p.Enum, ", "))
		}
		if p.MaxLength > 0 && utf8.RuneCountInString(text) > p.MaxLength {
			return fmt.Errorf("%s must be at most %d characters", name, p.MaxLength)
		}
	case "integer":
		number, _ := value.(json.Number)
		if _, err := number.Int64(); err != nil {
			return fmt.Errorf("%s must be an integer", name)
		}
	case "array":
		items, ok := value.([]any)
		if !ok {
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
