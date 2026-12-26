package media

import (
	"cmp"
	"mime"
	"strings"
)

// Go defaults .webm to audio and relies on the host MIME database for .mov.
func ContentType(ext string) string {
	switch strings.ToLower(ext) {
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".mov":
		return "video/quicktime"
	}
	return cmp.Or(mime.TypeByExtension(ext), "application/octet-stream")
}
