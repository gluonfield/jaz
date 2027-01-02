package prompt

import (
	"strings"
	"testing"
)

func TestPrefixScopesRoleAndSurface(t *testing.T) {
	common := policy("policy")
	for _, role := range []Role{Thread, Bot} {
		for _, surface := range []Surface{Chat, Widget, Canvas} {
			acp := Prefix(role, surface, ACP)
			if strings.Count(acp, common) != 1 {
				t.Fatalf("%s/%s: expected the complete shared policy exactly once", role, surface)
			}
			identity, ok := strings.CutSuffix(Prefix(role, surface, Direct), acp)
			if !ok || !strings.Contains(identity, "apply_patch") || strings.Contains(acp, "apply_patch") {
				t.Fatalf("%s/%s: only Direct should add the Jaz identity before the shared policy", role, surface)
			}
			check := func(want bool, markers ...string) {
				t.Helper()
				for _, marker := range markers {
					if strings.Contains(acp, marker) != want {
						t.Errorf("%s/%s: expected %q present=%t", role, surface, marker, want)
					}
				}
			}
			check(true, "create_thread", "send_message_to_thread", "One task, one thread per codebase")
			check(true, "## Irreversible actions", "## Personal information", "jaz-artifact", "jaz-map", "show_map")
			check(role == Bot, "bot_document_update", "worktree: true", "Delegate all engineering")
			check(role == Thread, "wait_threads", "list_agent_options")
			check(surface != Canvas, "widget_guide", "widgetkit", "widget.json", "create_artifact")
			check(surface == Chat, "show_widget", "small targeted diffs", "Never rewrite or resend full inline HTML", "`paths`")
			check(surface == Chat, "save: true", "target_app_id", "web-artifacts-builder")
			check(surface == Widget, "## Board app")
			check(surface == Canvas, "canvas.json", "layout.json")
			check(false, "prepare_app_draft", "publish_artifact", "show_artifact", "artifact_guide", "publish_app", "visualize_", "visualise_", "`create_file`")
		}
	}
}
