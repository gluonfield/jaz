package preview_test

import (
	"strings"
	"testing"

	"github.com/gluonfield/jaz/protocol/preview"
)

func TestReply(t *testing.T) {
	for _, tc := range []struct{ message, want string }{
		{"## **Résumé** [ready](https://example.org)", "Résumé ready"},
		{"# Checks\n\n```sh\ngo test ./...\n```\n\n- **All**   `checks` &amp; ~~warnings~~ passed. More details.", "All checks & warnings passed."},
		{"```sh\ngo test ./...\n```", "go test ./..."},
		{"```jaz-artifact Price comparison\n<script>loadData()</script>\n```", "Price comparison"},
		{"> ```jaz-map\n> private JSON\n> ```\n\nVisible prose.", "Visible prose."},
		{"````jaz-artifact\n```\nprivate content\n````", ""},
		{"<https://example.org>", "https://example.org"},
		{"<!-- internal detail -->\n## **C#**", "C#"},
		{"<script>hidden()</script>\n\n**Ready.**", "Ready."},
		{"| Job | Status |\n| --- | :---: |\n| Build | **Passed** |", "Job Status Build Passed"},
		{"- [x] 2 * 3 * 4 = **24**", "2 * 3 * 4 = 24"},
		{"> 1. _Build_\nfinished **today**. More.", "Build finished today."},
		{"See [build](https://example.org/a_(test)) and `__init__`.", "See build and __init__."},
		{"**" + strings.Repeat("界", 141) + "**", strings.Repeat("界", 140) + "…"},
		{strings.Repeat("界", 139) + ". More", strings.Repeat("界", 139) + "."},
		{" \n\t", ""},
	} {
		if got := preview.Reply(tc.message); got != tc.want {
			t.Errorf("preview of %q = %q, want %q", tc.message, got, tc.want)
		}
	}
}
