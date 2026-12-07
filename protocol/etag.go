package protocol

import (
	"crypto/sha256"
	"fmt"
	"strings"
)

func ETag(body []byte) string {
	return fmt.Sprintf(`"%x"`, sha256.Sum256(body))
}

// MatchesETag applies If-None-Match weak comparison to all header field lines.
// A comma inside an entity tag is part of the opaque value.
func MatchesETag(fields []string, tag string) bool {
	tag = strings.TrimPrefix(tag, "W/")
	for _, field := range fields {
		if strings.TrimSpace(field) == "*" {
			return true
		}
		for {
			field = strings.TrimPrefix(strings.TrimLeft(field, " \t,"), "W/")
			if !strings.HasPrefix(field, `"`) {
				break
			}
			end := strings.IndexByte(field[1:], '"')
			if end < 0 {
				break
			}
			candidate := field[:end+2]
			field = strings.TrimLeft(field[end+2:], " \t")
			if field != "" && field[0] != ',' {
				break
			}
			if candidate == tag {
				return true
			}
		}
	}
	return false
}
