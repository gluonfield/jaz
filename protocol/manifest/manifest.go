package manifest

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"regexp"
	"strings"
)

var (
	ErrNotPlugin = errors.New("not a plugin: no supported manifest")
	safeNameRe   = regexp.MustCompile(`^[a-z0-9]+([._-][a-z0-9]+)*$`)
)

func SafeName(value string) bool {
	return len(value) > 0 && len(value) <= 64 && safeNameRe.MatchString(value)
}

type Page struct {
	View string `json:"view"`
}

type ToolDecl struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"inputSchema,omitempty"`
	Schema      json.RawMessage `json:"input_schema,omitempty"`
	Execution   string          `json:"execution,omitempty"`
}

type Manifest struct {
	Warnings         []string        `json:"warnings,omitempty"`
	Name             string          `json:"name"`
	DisplayName      string          `json:"display_name"`
	Description      string          `json:"description,omitempty"`
	Version          string          `json:"version,omitempty"`
	Category         string          `json:"category,omitempty"`
	Author           string          `json:"author,omitempty"`
	AuthorURL        string          `json:"author_url,omitempty"`
	Homepage         string          `json:"homepage,omitempty"`
	Repository       string          `json:"repository,omitempty"`
	Keywords         []string        `json:"keywords,omitempty"`
	IconPath         string          `json:"icon_path,omitempty"`
	IconDataURL      string          `json:"icon_data_url,omitempty"`
	SuggestedPrompts []string        `json:"suggested_prompts,omitempty"`
	Page             *Page           `json:"page,omitempty"`
	ManifestPath     string          `json:"manifest_path,omitempty"`
	ExtraSkillPaths  []string        `json:"extra_skill_paths,omitempty"`
	MCPURL           string          `json:"mcp_url,omitempty"`
	MCPAuth          string          `json:"mcp_auth,omitempty"`
	MCPServers       json.RawMessage `json:"mcp_servers,omitempty"`
	Tools            []ToolDecl      `json:"tools,omitempty"`
	Execution        string          `json:"execution,omitempty"` // cloud | sandbox | device
	Privacy          string          `json:"privacy,omitempty"`   // org | personal
	Skills           []SkillMeta     `json:"skills,omitempty"`
}

type SkillMeta struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	RelDir      string `json:"rel_dir"`
}

var paths = [...]string{
	"plugin.json",
	".codex-plugin/plugin.json",
	".claude-plugin/plugin.json",
	".cursor-plugin/plugin.json",
	".antigravity-plugin/plugin.json",
	".gemini-plugin/plugin.json",
}

type stringList []string

func (s *stringList) UnmarshalJSON(data []byte) error {
	var single string
	if json.Unmarshal(data, &single) == nil {
		if single != "" {
			*s = []string{single}
		}
		return nil
	}
	var multi []string
	if err := json.Unmarshal(data, &multi); err != nil {
		return err
	}
	*s = multi
	return nil
}

type authorField struct {
	Name string
	URL  string
}

func (a *authorField) UnmarshalJSON(data []byte) error {
	var single string
	if json.Unmarshal(data, &single) == nil {
		a.Name = strings.TrimSpace(single)
		return nil
	}
	var obj struct {
		Name string `json:"name"`
		URL  string `json:"url"`
	}
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	a.Name = strings.TrimSpace(obj.Name)
	a.URL = strings.TrimSpace(obj.URL)
	return nil
}

type repoField string

func (r *repoField) UnmarshalJSON(data []byte) error {
	var single string
	if json.Unmarshal(data, &single) == nil {
		*r = repoField(strings.TrimSpace(single))
		return nil
	}
	var obj struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	*r = repoField(strings.TrimSpace(obj.URL))
	return nil
}

type rawManifest struct {
	Name             string          `json:"name"`
	DisplayName      string          `json:"displayName"`
	Description      string          `json:"description"`
	Version          string          `json:"version"`
	Category         stringList      `json:"category"`
	Author           authorField     `json:"author"`
	Homepage         string          `json:"homepage"`
	Repository       repoField       `json:"repository"`
	Keywords         []string        `json:"keywords"`
	Tags             []string        `json:"tags"`
	Logo             string          `json:"logo"`
	Icon             string          `json:"icon"`
	SuggestedPrompts stringList      `json:"suggestedPrompts"`
	Examples         stringList      `json:"examples"`
	Skills           stringList      `json:"skills"`
	MCPURL           string          `json:"mcp_url"`
	MCPURLCamel      string          `json:"mcpUrl"`
	MCPAuth          string          `json:"mcpAuth"`
	MCPAuthSnake     string          `json:"mcp_auth"`
	MCPServers       json.RawMessage `json:"mcpServers"`
	MCPServersSnake  json.RawMessage `json:"mcp_servers"`
	Tools            []ToolDecl      `json:"tools"`
	Page             *Page           `json:"page"`
	Execution        string          `json:"execution"`
	Privacy          string          `json:"privacy"`
	Interface        struct {
		DisplayName      string     `json:"displayName"`
		ShortDescription string     `json:"shortDescription"`
		LongDescription  string     `json:"longDescription"`
		DeveloperName    string     `json:"developerName"`
		Category         stringList `json:"category"`
		WebsiteURL       string     `json:"websiteURL"`
		Logo             string     `json:"logo"`
		DefaultPrompt    stringList `json:"defaultPrompt"`
	} `json:"interface"`
}

func Read(files fs.FS, fallbackName string) (Manifest, error) {
	var primary Manifest
	for _, rel := range paths {
		data, err := fs.ReadFile(files, rel)
		if err != nil {
			if primary.Name != "" || errors.Is(err, fs.ErrNotExist) {
				continue
			}
			return Manifest{}, err
		}
		extra, err := Decode(data, rel, fallbackName)
		if err != nil {
			if primary.Name == "" {
				return Manifest{}, fmt.Errorf("%s: %w", rel, err)
			}
			continue
		}
		if primary.Name == "" {
			primary = extra
		} else if primary.Name == extra.Name {
			primary = merge(primary, extra)
		}
	}
	if primary.Name == "" {
		return Manifest{}, ErrNotPlugin
	}
	if !SafeName(primary.Name) {
		return Manifest{}, fmt.Errorf("%s: invalid plugin name %q", primary.ManifestPath, primary.Name)
	}
	primary.DisplayName = cmp.Or(primary.DisplayName, primary.Name)
	return primary, nil
}

func Decode(data []byte, rel, fallbackName string) (Manifest, error) {
	var raw rawManifest
	if err := json.Unmarshal(data, &raw); err != nil {
		return Manifest{}, err
	}
	name := strings.TrimSpace(raw.Name)
	if name == "" && rel == "plugin.json" {
		name = fallbackName
	}
	if name == "" {
		return Manifest{}, errors.New("plugin name is required")
	}
	category := firstNonEmpty(raw.Category)
	if category == "" {
		category = firstNonEmpty(raw.Interface.Category)
	}
	keywords := raw.Keywords
	if len(keywords) == 0 {
		keywords = raw.Tags
	}
	prompts := []string(raw.SuggestedPrompts)
	if len(prompts) == 0 {
		prompts = []string(raw.Examples)
	}
	if len(prompts) == 0 {
		prompts = []string(raw.Interface.DefaultPrompt)
	}
	var page *Page
	if raw.Page != nil && strings.TrimSpace(raw.Page.View) != "" {
		page = &Page{View: strings.TrimSpace(raw.Page.View)}
	}
	mcpServers := raw.MCPServers
	if len(mcpServers) == 0 {
		mcpServers = raw.MCPServersSnake
	}
	return Manifest{
		Name:             name,
		DisplayName:      cmp.Or(strings.TrimSpace(raw.DisplayName), strings.TrimSpace(raw.Interface.DisplayName)),
		Description:      cmp.Or(strings.TrimSpace(raw.Description), strings.TrimSpace(raw.Interface.ShortDescription), strings.TrimSpace(raw.Interface.LongDescription)),
		Version:          strings.TrimSpace(raw.Version),
		Category:         strings.TrimSpace(category),
		Author:           cmp.Or(raw.Author.Name, strings.TrimSpace(raw.Interface.DeveloperName)),
		AuthorURL:        raw.Author.URL,
		Homepage:         cmp.Or(strings.TrimSpace(raw.Homepage), strings.TrimSpace(raw.Interface.WebsiteURL)),
		Repository:       string(raw.Repository),
		Keywords:         keywords,
		IconPath:         cmp.Or(strings.TrimSpace(raw.Logo), strings.TrimSpace(raw.Icon), strings.TrimSpace(raw.Interface.Logo)),
		SuggestedPrompts: prompts,
		Page:             page,
		ManifestPath:     rel,
		ExtraSkillPaths:  []string(raw.Skills),
		MCPURL:           cmp.Or(strings.TrimSpace(raw.MCPURL), strings.TrimSpace(raw.MCPURLCamel)),
		MCPAuth:          strings.TrimSpace(cmp.Or(raw.MCPAuth, raw.MCPAuthSnake)),
		MCPServers:       mcpServers,
		Tools:            raw.Tools,
		Execution:        strings.TrimSpace(raw.Execution),
		Privacy:          strings.TrimSpace(raw.Privacy),
	}, nil
}

func merge(base, extra Manifest) Manifest {
	base.DisplayName = cmp.Or(base.DisplayName, extra.DisplayName)
	base.Description = cmp.Or(base.Description, extra.Description)
	base.Version = cmp.Or(base.Version, extra.Version)
	base.Category = cmp.Or(base.Category, extra.Category)
	base.Author = cmp.Or(base.Author, extra.Author)
	base.AuthorURL = cmp.Or(base.AuthorURL, extra.AuthorURL)
	base.Homepage = cmp.Or(base.Homepage, extra.Homepage)
	base.Repository = cmp.Or(base.Repository, extra.Repository)
	base.IconPath = cmp.Or(base.IconPath, extra.IconPath)
	base.MCPURL = cmp.Or(base.MCPURL, extra.MCPURL)
	base.MCPAuth = cmp.Or(base.MCPAuth, extra.MCPAuth)
	base.Execution = cmp.Or(base.Execution, extra.Execution)
	base.Privacy = cmp.Or(base.Privacy, extra.Privacy)
	if len(base.MCPServers) == 0 {
		base.MCPServers = extra.MCPServers
	}
	if len(base.Tools) == 0 {
		base.Tools = extra.Tools
	}
	if len(base.Keywords) == 0 {
		base.Keywords = extra.Keywords
	}
	if len(base.SuggestedPrompts) == 0 {
		base.SuggestedPrompts = extra.SuggestedPrompts
	}
	if base.Page == nil {
		base.Page = extra.Page
	}
	return base
}

func firstNonEmpty(items []string) string {
	for _, s := range items {
		if trimmed := strings.TrimSpace(s); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
