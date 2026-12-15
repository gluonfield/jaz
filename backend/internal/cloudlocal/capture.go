package cloudlocal

import (
	"cmp"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/gluonfield/jaz/protocol"
)

type capture struct {
	text      strings.Builder
	citations []protocol.Citation
	steps     []protocol.NativeStep
	calls     map[string][2]int
}

var unsafeName = regexp.MustCompile("[^A-Za-z0-9_-]")

func (c *capture) record(event protocol.Event) {
	if event.Type == InputEventType {
		c.steps = append(c.steps, protocol.NativeStep{InputID: event.Content})
		return
	}
	if event.Type == protocol.TypeACPMessage {
		c.text.WriteString(event.Content)
	}
	if event.ACP == nil {
		return
	}
	switch event.Type {
	case "acp_image":
		for _, image := range event.ACP.Images {
			if image.Base64 == "" && image.URL == "" {
				continue
			}
			image.Path = ""
			if image.Base64 != "" {
				image.URL = ""
			}
			if len(c.steps) == 0 || len(c.steps[len(c.steps)-1].Tools) > 0 {
				c.steps = append(c.steps, protocol.NativeStep{})
			}
			step := &c.steps[len(c.steps)-1]
			step.Images = append(step.Images, image)
		}
	case "acp_citations", protocol.TypeACPMessage:
		c.citations = append(c.citations, event.ACP.Citations...)
	case "acp_tool":
		for _, call := range event.ACP.ToolCalls {
			if call.ID == "" {
				continue
			}
			pos, ok := c.calls[call.ID]
			if !ok {
				if c.calls == nil {
					c.calls = map[string][2]int{}
				}
				if len(c.steps) == 0 {
					c.steps = append(c.steps, protocol.NativeStep{})
				}
				step := &c.steps[len(c.steps)-1]
				pos = [2]int{len(c.steps) - 1, len(step.Tools)}
				c.calls[call.ID] = pos
				step.Tools = append(step.Tools, protocol.ToolExchange{})
			}
			name := unsafeName.ReplaceAllString(call.ToolName, "_")
			args := json.RawMessage("{}")
			if len(call.RawInput) > 0 {
				args, _ = json.Marshal(call.RawInput)
			}
			call.RawInput = nil
			output, _ := json.Marshal(call)
			c.steps[pos[0]].Tools[pos[1]] = protocol.ToolExchange{Name: cmp.Or(name[:min(64, len(name))], "local_tool"), Arguments: args, Output: string(output), IsError: call.Status != "completed"}
		}
	}
}
