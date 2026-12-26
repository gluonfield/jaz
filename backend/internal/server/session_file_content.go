package server

import (
	"mime"
	"net/http"
	"os"

	"github.com/gluonfield/jaz/backend/internal/media"
)

func serveSessionFileContent(w http.ResponseWriter, r *http.Request, name string, file *os.File, info os.FileInfo) {
	contentType := media.ContentType(name)
	mediaType, _, _ := mime.ParseMediaType(contentType)
	disposition := "attachment"
	switch {
	case inlineAssetMediaType(mediaType), mediaType == "image/bmp", mediaType == "image/vnd.microsoft.icon", mediaType == "image/x-icon":
		if r.URL.Query().Get("download") != "1" {
			disposition = "inline"
		}
	case mediaType != "image/svg+xml":
		contentType = "application/octet-stream"
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	serveSandboxedFile(w, r, name, file, info, contentType, disposition)
}

func serveSandboxedFile(w http.ResponseWriter, r *http.Request, name string, file *os.File, info os.FileInfo, contentType, disposition string) {
	w.Header().Set("Content-Type", contentType)
	header := mime.FormatMediaType(disposition, map[string]string{"filename": name})
	if header == "" {
		header = disposition
	}
	w.Header().Set("Content-Disposition", header)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("ETag", fileETag(info))
	http.ServeContent(w, r, name, info.ModTime(), file)
}
