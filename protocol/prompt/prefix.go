package prompt

import (
	"cmp"
	"embed"
	"strings"
)

const Revision = "jaz-platform/v1"
const BrokerRevision = "jaz-tool-broker/v1"

type Role string

const (
	Thread Role = "thread"
	Bot    Role = "bot"
)

type Surface string

const (
	Chat   Surface = "chat"
	Widget Surface = "widget"
	Canvas Surface = "canvas"
)

type Runtime string

const (
	ACP     Runtime = "acp"
	Direct  Runtime = "direct"
	Utility Runtime = "utility"
)

//go:embed *-v1.md
var policies embed.FS

func Prefix(role Role, surface Surface, runtime Runtime) string {
	return PrefixWithVerbosity(role, surface, runtime, Concise)
}

// PrefixWithVerbosity accepts only code-owned variants. ACP adds this to the native agent's
// own instructions; Direct also supplies Jaz's identity.
func PrefixWithVerbosity(role Role, surface Surface, runtime Runtime, v Verbosity) string {
	if runtime == Utility {
		return "You are Jaz. Complete the supplied task and return its result."
	}
	if role != Bot {
		role = Thread
	}
	if surface != Widget && surface != Canvas {
		surface = Chat
	}
	style := cmp.Or(responseStyles[v], responseStyles[Concise])
	style = "## Response style\n\n" + style + " Follow explicit requests for length or detail."
	parts := []string{policy(string(role)), policy("policy"), policy(string(surface)), style}
	if runtime == Direct {
		parts = append([]string{policy("direct")}, parts...)
	}
	return strings.Join(parts, "\n\n")
}

func CanvasGuide() string {
	return policy("canvas")
}

func policy(name string) string {
	data, err := policies.ReadFile(name + "-v1.md")
	if err != nil {
		panic(err)
	}
	return strings.TrimSpace(string(data))
}
