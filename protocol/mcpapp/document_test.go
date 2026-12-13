package mcpapp

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLegacyAndStandardDescriptors(t *testing.T) {
	meta := map[string]any{
		"openai/outputTemplate":   "ui://reports/legacy",
		"openai/visibility":       "private",
		"openai/widgetAccessible": false,
	}
	d := Describe(meta)
	if !d.Skybridge || d.ResourceURI != "ui://reports/legacy" || ResourceMIME("text/html; charset=utf-8", d.Skybridge) != SkybridgeMIMEType {
		t.Fatal("the legacy template was not selected")
	}
	raw, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	var restored Descriptor
	if err := json.Unmarshal(raw, &restored); err != nil || restored.VisibleTo("app") || restored.VisibleTo("model") {
		t.Fatalf("private, inaccessible tool lost restrictions on reload: %s, %v", raw, err)
	}
	delete(meta, "openai/widgetAccessible")
	d = Describe(meta)
	if d.VisibleTo("model") || !d.VisibleTo("app") {
		t.Fatal("private tool exposed to model")
	}
	meta["ui"] = map[string]any{"resourceUri": "ui://reports/new", "visibility": []string{"model"}}
	d = Describe(meta)
	if d.Skybridge || d.ResourceURI != "ui://reports/new" || !d.VisibleTo("model") || d.VisibleTo("app") {
		t.Fatal("the standard descriptor must take precedence")
	}
	if !IsHTML(`text/html; charset=utf-8; profile="mcp-app"`) || IsHTML("text/html;profile=unrelated") || ResourceMIME(MIMEType, true) != MIMEType {
		t.Fatal("incorrect MCP App profile negotiation")
	}
}

func TestDocumentScopesResourcesToDeclaredDirectives(t *testing.T) {
	html := Document("<!doctype html><script>app()</script>", MIMEType, map[string]any{
		"ui": map[string]any{"csp": map[string]any{
			"connectDomains":  []string{},
			"resourceDomains": []string{"https://cdn.example", "https://evil.example; connect-src *"},
			"frameDomains":    []string{"https://frames.example"},
		}},
		"openai/widgetCSP": map[string]any{
			"connect_domains":  []string{"https://legacy.example"},
			"base_uri_domains": []string{"https://base.example"},
		},
	})
	policy, _, _ := strings.Cut(html, "<script")
	if !strings.HasPrefix(policy, `<!doctype html><meta http-equiv="Content-Security-Policy"`) ||
		strings.Contains(policy, "evil.example") || strings.Contains(policy, "legacy.example") {
		t.Fatalf("unsafe widget document policy: %s", policy)
	}
	for _, directive := range []string{
		"script-src 'unsafe-inline' 'unsafe-eval' https://cdn.example;",
		"connect-src 'none';", "frame-src https://frames.example;", "base-uri https://base.example;",
	} {
		if !strings.Contains(policy, directive) {
			t.Errorf("missing %s in %s", directive, policy)
		}
	}
}
