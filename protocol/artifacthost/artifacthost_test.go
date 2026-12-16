package artifacthost

import (
	"strings"
	"testing"
)

// Hosts inline these files into documents they do not otherwise parse.
func TestHostFilesStayInsideTheirElements(t *testing.T) {
	for name, css := range map[string]string{"tokens": Tokens, "widget": Widget} {
		if strings.Contains(css, "<") {
			t.Fatalf("%s CSS must not contain '<', which could close its <style> element", name)
		}
	}
	if strings.Contains(strings.ToLower(Bridge), "</script") {
		t.Fatal("bridge must not contain '</script', which would close its <script> element")
	}
}
