package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestCanonicalSchemaTypeScript(t *testing.T) {
	spec, err := os.ReadFile("../../" + schemaPath)
	if err != nil {
		t.Fatal(err)
	}
	var document struct {
		Components struct {
			Schemas map[string]json.RawMessage
		}
	}
	if err := json.Unmarshal(spec, &document); err != nil {
		t.Fatal(err)
	}
	generated, err := typeScript(document.Components.Schemas)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(generated), "unknown | unknown") {
		t.Fatal("a union lost all of its member types")
	}
}

func TestObjectUnionInheritsBaseFieldsAndBranchRequirements(t *testing.T) {
	for _, union := range []string{"anyOf", "oneOf"} {
		spec := `{"type":"object","properties":{"id":{"type":"number"},"text":{"type":"string"},"images":{"type":"array","items":{"$ref":"#/components/schemas/Image"}}},"required":["id"],"` + union + `":[{"required":["text"],"properties":{"text":{"minLength":1}}},{"required":["images"],"properties":{"images":{"minItems":1}}}]}`
		var input schema
		if err := json.Unmarshal([]byte(spec), &input); err != nil {
			t.Fatal(err)
		}
		want := "{\n  id: number\n  images?: Array<Image>\n  text: string\n} | {\n  id: number\n  images: Array<Image>\n  text?: string\n}"
		if got := input.ts(""); got != want {
			t.Fatalf("%s: got %s, want %s", union, got, want)
		}
	}
}
