package swarm

import (
	"regexp"
	"slices"
	"strings"
)

var namePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,47}$`)
var mentionPattern = regexp.MustCompile(`(?i)(?:^|[^a-z0-9_@.+-])(@[a-z0-9][a-z0-9_-]*)`)

func ValidName(name string) bool {
	return name != "all" && namePattern.MatchString(name)
}

func ParseMentions(text string) []string {
	var names []string
	for _, match := range mentionPattern.FindAllStringSubmatch(text, -1) {
		name := strings.ToLower(match[1][1:])
		if !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	return names
}

func ResolveTargets(mentions []string, author string, members []SwarmMember) []string {
	var targets []string
	for _, member := range members {
		if member.State == Killed || member.Name == author {
			continue
		}
		for _, mention := range mentions {
			if mention == "all" || member.Name == mention || GroupMember(member.Name, mention) {
				targets = append(targets, member.Name)
				break
			}
		}
	}
	slices.Sort(targets)
	return targets
}

func ParseScreenshots(text string) []string {
	var paths []string
	for line := range strings.SplitSeq(text, "\n") {
		line = strings.TrimSpace(line)
		if path, ok := strings.CutPrefix(line, "Screenshot:"); ok {
			path = strings.Trim(strings.TrimSpace(path), "`")
			if path != "" && !slices.Contains(paths, path) {
				paths = append(paths, path)
			}
		}
	}
	return paths
}
