package filetype

import (
	"cmp"
	"mime"
	"path"
	"strings"
)

// These types vary by host. In particular, Go defaults .webm to audio.
var playbackTypes = map[string]string{
	".mp3":  "audio/mpeg",
	".wav":  "audio/wav",
	".m4a":  "audio/mp4",
	".aac":  "audio/aac",
	".ogg":  "audio/ogg",
	".flac": "audio/flac",
	".mp4":  "video/mp4",
	".mov":  "video/quicktime",
	".webm": "video/webm",
}

var assetTypes = map[string]string{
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

func PlaybackType(name string) string {
	return playbackTypes[strings.ToLower(path.Ext(name))]
}

func IsPlaybackType(contentType string) bool {
	for _, t := range playbackTypes {
		if t == contentType {
			return true
		}
	}
	return false
}

func ContentType(name string) string {
	ext := strings.ToLower(path.Ext(name))
	if known := cmp.Or(playbackTypes[ext], assetTypes[ext]); known != "" {
		return known
	}
	return cmp.Or(mime.TypeByExtension(ext), "application/octet-stream")
}
