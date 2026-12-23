package acp

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSupportedSteerMethod(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		want steerMethod
	}{
		{"prompt queue", `{"agentCapabilities":{"_meta":{"claudeCode":{"promptQueueing":true}}}}`, steerPromptQueueing},
		{"native", `{"_meta":{"steering":{"supported":true,"waitForCompletion":true}}}`, steerNative},
		{"Grok 1.0.25 initialization", `{"_meta":{"grokShell":true,"agentVersion":"1.0.25"}}`, steerGrokInterject},
		{"unknown agent", `{"agentCapabilities":{"loadSession":true}}`, steerUnsupported},
		{"Antigravity first supporting release", `{"agentInfo":{"name":"Antigravity ACP Server","version":"1.5.0"},"agentCapabilities":{"_meta":{"antigravity":{}}}}`, steerPromptQueueing},
		{"old Antigravity", `{"agentInfo":{"name":"Antigravity ACP Server","version":"1.4.99"},"agentCapabilities":{"_meta":{"antigravity":{}}}}`, steerUnsupported},
		{"unversioned Antigravity", `{"agentInfo":{"name":"Antigravity ACP Server"},"agentCapabilities":{"_meta":{"antigravity":{}}}}`, steerUnsupported},
		{"Antigravity metadata alone", `{"agentInfo":{"name":"other","version":"1.5.14"},"agentCapabilities":{"_meta":{"antigravity":{}}}}`, steerUnsupported},
		{"Antigravity identity alone", `{"agentInfo":{"name":"Antigravity ACP Server","version":"1.5.14"}}`, steerUnsupported},
		{"malformed Antigravity metadata", `{"agentInfo":{"name":"Antigravity ACP Server","version":"1.5.14"},"agentCapabilities":{"_meta":{"antigravity":true}}}`, steerUnsupported},
		{"Antigravity queueing disabled", `{"agentInfo":{"name":"Antigravity ACP Server","version":"1.5.14"},"agentCapabilities":{"_meta":{"antigravity":{},"promptQueueing":false}}}`, steerUnsupported},
		{"Antigravity steering disabled", `{"agentInfo":{"name":"Antigravity ACP Server","version":"1.5.14"},"agentCapabilities":{"_meta":{"antigravity":{}}},"_meta":{"steering":{"supported":false}}}`, steerUnsupported},
		{"prompt queue wins", `{"agentCapabilities":{"_meta":{"claudeCode":{"promptQueueing":true}}},"_meta":{"steering":{"supported":true,"waitForCompletion":true}}}`, steerPromptQueueing},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var job jobState
			job.setPromptCapabilities(json.RawMessage(test.raw))
			if got := job.steerMethod; got != test.want {
				t.Fatalf("supportedSteerMethod() = %q, want %q", got, test.want)
			}
		})
	}
}

func TestValidateProcessLifecycleRequiresManagedKimiPromptAppend(t *testing.T) {
	without := json.RawMessage(`{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}`)
	with := json.RawMessage(`{"protocolVersion":1,"agentCapabilities":{"loadSession":true},"_meta":{"jaz.dev/systemPromptAppend":true}}`)
	managed := AgentConfig{ManagedAdapter: AgentKimi}
	if err := validateProcessLifecycle(AgentKimi, managed, without); err == nil || !strings.Contains(err.Error(), systemPromptAppendMeta) {
		t.Fatalf("managed kimi without prompt append: %v", err)
	}
	if err := validateProcessLifecycle(AgentKimi, managed, with); err != nil {
		t.Fatal(err)
	}
	if err := validateProcessLifecycle(AgentKimi, AgentConfig{Command: "kimi"}, without); err != nil {
		t.Fatalf("user-configured kimi command: %v", err)
	}
}
