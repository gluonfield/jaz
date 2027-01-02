package media

import (
	"cmp"
	"mime"
	"path/filepath"
	"strings"
)

// These types vary by host. In particular, Go defaults .webm to audio.
var fileTypes = map[string]string{
	".mp3":     "audio/mpeg",
	".wav":     "audio/wav",
	".m4a":     "audio/mp4",
	".aac":     "audio/aac",
	".ogg":     "audio/ogg",
	".flac":    "audio/flac",
	".mp4":     "video/mp4",
	".mov":     "video/quicktime",
	".webm":    "video/webm",
	".glb":     "model/gltf-binary",
	".gltf":    "model/gltf+json",
	".stl":     "model/stl",
	".obj":     "model/obj",
	".ifc":     "application/x-step",
	".step":    "application/step",
	".stp":     "application/step",
	".parquet": "application/vnd.apache.parquet",
	".ktx2":    "image/ktx2",
	".wasm":    "application/wasm",
	".pdf":     "application/pdf",
}

func ContentType(name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	if known := fileTypes[ext]; known != "" {
		return known
	}
	return cmp.Or(mime.TypeByExtension(ext), "application/octet-stream")
}
