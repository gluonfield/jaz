package appbundle

import (
	"errors"
	"regexp"
	"slices"
	"strings"
)

var artifactSlugSeparator = regexp.MustCompile("([^\\pL\\pN])+")

func ChatArtifactKey(threadID, targetID, key, title string) (string, error) {
	if threadID == "" || targetID != "" {
		return "", nil
	}
	key = strings.TrimSpace(key)
	if strings.ContainsRune(key, 0) {
		return "", errors.New("artifact key cannot contain a NUL character")
	}
	if key == "" {
		key = strings.Trim(artifactSlugSeparator.ReplaceAllString(strings.ToLower(title), "-"), "-")
		if key == "" {
			key = strings.ToLower(title)
		}
	}
	return "thread-artifact:" + key, nil
}

func (b Bundle) HasWidget() bool {
	return slices.ContainsFunc(b.Files, func(file FileEntry) bool { return file.Path == WidgetPath })
}
