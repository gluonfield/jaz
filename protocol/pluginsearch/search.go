package pluginsearch

import (
	"slices"
	"strings"
	"unicode"
)

type Input struct {
	Query string `json:"query"`
}

type Result struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Installed   bool     `json:"installed"`
	Enabled     bool     `json:"enabled"`
	Connected   *bool    `json:"connected,omitempty"`
	Accounts    []string `json:"accounts,omitempty"`
	PreviewLink string   `json:"preview_link"`
	ConnectLink string   `json:"connect_link,omitempty"`
	Status      string   `json:"status,omitempty"`
	Reason      string   `json:"reason,omitempty"`
	PluginID    string   `json:"plugin_id,omitempty"`
	Execution   string   `json:"execution,omitempty"`
	Privacy     string   `json:"privacy,omitempty"`
}

type Output struct {
	Plugins []Result `json:"plugins"`
}

type Entry struct {
	Result
	Terms      []string
	CanConnect bool
}

var aliases = map[string]string{
	"wolfram": "wolframalpha mathematica",
}

func words(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
}

func Search(query string, entries []Entry) Output {
	tokens := slices.DeleteFunc(words(query), func(s string) bool {
		return s == "plugin" || s == "plugins" || s == "connector" || s == "connectors" || s == "mcp"
	})
	target := strings.Join(tokens, "")
	exact := []Result{}
	var installed, other []Result
next:
	for _, item := range entries {
		r := item.Result
		name := strings.Join(words(r.Name), "")
		id := strings.Join(words(r.ID), "")
		text := strings.ToLower(strings.Join(item.Terms, " ")+" "+r.Description) + " " + id + " " + name + " " + aliases[r.ID]
		for _, token := range tokens {
			if !strings.Contains(text, token) {
				continue next
			}
		}
		r.PreviewLink = "jaz://plugin/" + r.ID
		if item.CanConnect {
			r.ConnectLink = r.PreviewLink + "/connect"
		}
		if target == name || target == id {
			exact = append(exact, r)
		} else if r.Installed {
			installed = append(installed, r)
		} else {
			other = append(other, r)
		}
	}
	hits := append(append(exact, installed...), other...)
	return Output{Plugins: hits[:min(len(hits), 20)]}
}
