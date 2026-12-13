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
		cleaned := strings.TrimPrefix(strings.Trim(strings.TrimPrefix(raw, "W/"), `"`), "rev-")
		rev, err := strconv.ParseInt(cleaned, 10, 64)
		if err != nil || rev < 0 {
			return nil, errors.New("invalid If-Match revision header")
		}
		return &rev, nil
	}
	if strings.TrimSpace(noneMatch) == "*" {
		var zero int64
		return &zero, nil
	}
	if bodyExpected != nil {
		if *bodyExpected < 0 {
			return nil, errors.New("expected_revision must be non-negative")
		}
		v := *bodyExpected
		return &v, nil
	}
	return nil, nil
}

func RevisionETag(rev int64) string {
	return fmt.Sprintf(`"rev-%d"`, rev)
}
