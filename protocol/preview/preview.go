// Package preview formats conversation text for lists and notifications.
package preview

import (
	"cmp"
	"html"
	"regexp"
	"strings"
)

const limit = 140

// Line keeps plain text on one line and never splits a UTF-8 character.
func Line(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if runes := []rune(text); len(runes) > limit {
		return string(runes[:limit]) + "…"
	}
	return text
}

// Reply prefers the first sentence of prose to a heading or literal block.
// It returns an empty string when there's no visible text to preview.
func Reply(markdown string) string {
	lead := firstBlock(hiddenHTML.ReplaceAllString(markdown, ""))
	if end := sentenceEnd.FindStringIndex(lead); end != nil {
		lead = lead[:end[0]+1]
	}
	return Line(lead)
}

var (
	hiddenHTML  = regexp.MustCompile(`(?is)<!--.*?(?:-->|$)|<script\b.*?(?:</script>|$)|<style\b.*?(?:</style>|$)`)
	sentenceEnd = regexp.MustCompile(`[.!?](?:\s|$)`)
	prefix      = regexp.MustCompile(`^(?:>\s*|[-+*]\s+|[0-9]+[.)]\s+|\[[ xX]\]\s+)+`)
	heading     = regexp.MustCompile(`^#{1,6}\s+`)
	link        = regexp.MustCompile(`!?\[([^\]]*)\](?:\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\])|<(https?://[^>]+)>`)
	// Consume inline code before matching emphasis inside it.
	markup = regexp.MustCompile("`+([^`]+)`+" +
		`|</?[a-zA-Z]+(?:\s[^>]*)?>|\*\*|__|~~` +
		`|\*([^*\s][^*]*)\*|\b_([^_]+)_\b`)
)

func firstBlock(markdown string) string {
	var prose strings.Builder
	var alternate string
	for markdown != "" {
		var line string
		line, markdown, _ = strings.Cut(markdown, "\n")
		line = strings.TrimSpace(line)
		stripped := prefix.ReplaceAllString(line, "")
		isHeading := heading.MatchString(stripped)
		isCode := strings.HasPrefix(stripped, "```") || strings.HasPrefix(stripped, "~~~")
		if prose.Len() != 0 && (line == "" || line != stripped || isHeading || isCode) {
			break
		}
		if isCode {
			var label string
			label, markdown = codeBlock(stripped, markdown)
			alternate = cmp.Or(alternate, label)
			continue
		}
		text := inlineText(stripped)
		if isHeading {
			alternate = cmp.Or(alternate, heading.ReplaceAllString(text, ""))
		} else if strings.Trim(text, "-*_ ") != "" {
			prose.WriteString(text)
			prose.WriteByte(' ')
		}
	}
	return cmp.Or(prose.String(), alternate)
}

func inlineText(line string) string {
	if strings.HasPrefix(line, "|") && strings.HasSuffix(line, "|") {
		if strings.Trim(line, "|-: ") == "" {
			return ""
		}
		line = strings.ReplaceAll(strings.Trim(line, "|"), "|", " ")
	}
	line = link.ReplaceAllString(line, "$1$2")
	return html.UnescapeString(markup.ReplaceAllString(line, "$1$2$3"))
}

func codeBlock(open, rest string) (string, string) {
	info := strings.TrimLeft(open, open[:1])
	fence := open[:len(open)-len(info)]
	fields := strings.Fields(info)
	var first string
	for rest != "" {
		var line string
		line, rest, _ = strings.Cut(rest, "\n")
		line = strings.TrimSpace(line)
		if tail, ok := strings.CutPrefix(strings.TrimLeft(line, "> "), fence); ok && strings.Trim(tail, fence) == "" {
			break
		}
		first = cmp.Or(first, line)
	}
	// Only the title of an embedded widget is display text.
	if len(fields) > 0 && (fields[0] == "jaz-artifact" || fields[0] == "jaz-map") {
		return inlineText(strings.Join(fields[1:], " ")), rest
	}
	return first, rest
}
