package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
)

const schemaPath = "openapi.json"
const typesPath = "../frontend/src/renderer/src/lib/api/canonicalThreadTypes.ts"

func main() {
	check := flag.Bool("check", false, "check the schema and generated DTOs")
	flag.Parse()
	log.SetFlags(0)
	data, err := os.ReadFile(schemaPath)
	must(err)
	var document map[string]json.RawMessage
	must(json.Unmarshal(data, &document))
	var components map[string]json.RawMessage
	must(json.Unmarshal(document["components"], &components))
	var schemas map[string]json.RawMessage
	must(json.Unmarshal(components["schemas"], &schemas))

	for name, raw := range schemas {
		var marker struct {
			Generated bool `json:"x-jaz-generated"`
		}
		must(json.Unmarshal(raw, &marker))
		if marker.Generated {
			delete(schemas, name)
		}
	}
	for name, schema := range wireSchemas() {
		schema["x-jaz-generated"] = true
		schemas[name] = rawJSON(schema)
	}
	components["schemas"] = rawJSON(schemas)
	document["components"] = rawJSON(components)
	formatted, err := json.MarshalIndent(document, "", "  ")
	must(err)
	output, err := typeScript(schemas)
	must(err)

	write(schemaPath, append(formatted, '\n'), *check)
	write(typesPath, output, *check)
}

func rawJSON(value any) json.RawMessage {
	raw, err := json.Marshal(value)
	must(err)
	return raw
}

func write(path string, data []byte, check bool) {
	if !check {
		must(os.WriteFile(path, data, 0o644))
		return
	}
	current, err := os.ReadFile(path)
	must(err)
	if !bytes.Equal(current, data) {
		must(fmt.Errorf("%s differs, run go generate ./... in protocol", path))
	}
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
