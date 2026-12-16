package artifacthost

import (
	"strings"
	"testing"
)

// Hosts inline both files into documents they do not otherwise parse.
func TestHostFilesStayInsideTheirElements(t *testing.T) {
	if strings.Contains(CSS, "<") {
		t.Fatal("host CSS must not contain '<', which could close its <style> element")
	}
	if strings.Contains(strings.ToLower(Bridge), "</script") {
		t.Fatal("bridge must not contain '</script', which would close its <script> element")
	}
}
