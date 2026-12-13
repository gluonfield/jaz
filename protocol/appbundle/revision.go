package appbundle

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

func ExpectedRevision(match, noneMatch string, bodyExpected *int64) (*int64, error) {
	if raw := strings.TrimSpace(match); raw != "" {
		if raw == "*" {
			return nil, nil
		}
		tag := strings.TrimPrefix(raw, "W/")
		if len(tag) >= 2 && tag[0] == '"' && tag[len(tag)-1] == '"' {
			tag = tag[1 : len(tag)-1]
		}
		rev, err := strconv.ParseInt(strings.TrimPrefix(tag, "rev-"), 10, 64)
		if err != nil || rev < 0 {
			return nil, errors.New("invalid If-Match revision header")
		}
		return &rev, nil
	}
	if strings.TrimSpace(noneMatch) == "*" {
		var zero int64
		return &zero, nil
	}
	if bodyExpected != nil && *bodyExpected < 0 {
		return nil, errors.New("expected_revision must be non-negative")
	}
	return bodyExpected, nil
}

func RevisionETag(rev int64) string {
	return fmt.Sprintf(`"rev-%d"`, rev)
}
