// Package jazplatform renders separate thread and bot prompt extensions.
package jazplatform

import (
	"bytes"
	"embed"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/protocol/prompt"
	"text/template"

	"github.com/gluonfield/jaz/backend/internal/connections"
)

//go:embed *.tmpl
var promptTemplates embed.FS

var tmpl = template.Must(template.New("jazplatform").ParseFS(promptTemplates, "*.tmpl"))

// MemoryData carries the live jazmem horizons. LongTerm and ShortTerm always
// render (callers pass "(empty)" placeholders when blank); today's daily page
// renders only when it has content — SHORT_TERM.md is the curated carry-over,
// so older dailies are not injected. Nil MemoryData means memory is disabled
// and the whole memory block, protocol included, is omitted.
type MemoryData struct {
	Root                string
	CloudDB             bool
	LongTerm            string
	ShortTerm           string
	ShortTermCharacters int
	TodayName           string
	Today               string
}

type RuntimePaths struct {
	Root             string
	SkillsPath       string
	SessionsPath     string
	DefaultWorkspace string
	WorktreesPath    string
}

type CloudInstructions struct {
	HasOrg    bool
	OrgAgents string
}

// ProjectData is the Jaz Project a thread belongs to. Its files stay out of
// the prompt so it remains cacheable; agents reach them through tools.
// MemoryPath is set only where agents edit project memory as a file.
type ProjectData struct {
	Instructions string
	Memory       string
	MemoryPath   string
	FilesPath    string
}

type Data struct {
	Agents          string
	AgentNames      []string
	Cloud           *CloudInstructions
	Project         *ProjectData
	Date            string
	Time            string
	Timezone        string
	Weekday         string
	Human           string
	Cwd             string
	Device          string
	RuntimePaths    RuntimePaths
	BrowserEnabled  bool
	BotInstructions string
	CanvasDir       string
	CanvasFile      string
	Memory          *MemoryData
	Connections     []connections.AgentConnection
	Skills          string
}

func RenderContext(data Data) (prompt.Sections, error) {
	if data.Device == "mobile" {
		data.Device = "Mobile"
	} else {
		data.Device = "Desktop"
	}
	if data.CanvasDir != "" {
		data.CanvasFile = filepath.Join(data.CanvasDir, "canvas.json")
	}
	var sections prompt.Sections
	for _, section := range []struct {
		kind prompt.Kind
		name string
		data any
	}{
		{prompt.Instructions, "instructions", data},
		{prompt.Project, "project", data},
		{prompt.Identity, "bot", data},
		{prompt.Connections, "connections", data.Connections},
		{prompt.Capabilities, "agents", data},
		{prompt.Capabilities, "browser", data},
		{prompt.Skills, "", data.Skills},
		{prompt.Memory, "memory", data.Memory},
		{prompt.Environment, "environment", data},
	} {
		if section.name == "" {
			sections.Add(section.kind, data.Skills)
			continue
		}
		text, err := renderPromptModule(section.name, section.data)
		if err != nil {
			return nil, err
		}
		sections.Add(section.kind, text)
	}
	return sections, nil
}

func RenderCanvas(dir string) (string, error) {
	return "Canvas directory: " + dir + "\nCanvas file: " + filepath.Join(dir, "canvas.json") + "\n\n" + prompt.CanvasGuide(), nil
}

func renderPromptModule(name string, data any) (string, error) {
	var out bytes.Buffer
	err := tmpl.ExecuteTemplate(&out, name, data)
	return strings.TrimSpace(out.String()), err
}
