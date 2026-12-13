package mcpapp

import (
	"slices"
	"strings"
	"testing"
)

func TestLegacyAndStandardDescriptors(t *testing.T) {
	meta := map[string]any{
		"openai/outputTemplate":   "ui://reports/legacy",
		"openai/visibility":       "private",
		"openai/widgetAccessible": false,
	}
	if !Legacy(meta) || ResourceURI(meta) != "ui://reports/legacy" || ResourceMIME("text/html; charset=utf-8", Legacy(meta)) != SkybridgeMIMEType {
		t.Fatal("the legacy template was not selected")
	}
	if visibility := Visibility(meta); visibility == nil || len(visibility) != 0 {
		t.Fatalf("private, inaccessible tool visible to %v", visibility)
	}
	delete(meta, "openai/widgetAccessible")
	if !slices.Equal(Visibility(meta), []string{"app"}) {
		t.Fatal("private tool exposed to model")
	}
	meta["ui"] = map[string]any{"resourceUri": "ui://reports/new", "visibility": []string{"model"}}
	if Legacy(meta) || ResourceURI(meta) != "ui://reports/new" || !slices.Equal(Visibility(meta), []string{"model"}) {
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
