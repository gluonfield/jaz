package media

const (
	TypeInputImage = "input_image"
)

type Ref struct {
	Type         string `json:"type"`
	Text         string `json:"text,omitempty"`
	BlobPath     string `json:"blob_path"`
	OriginalPath string `json:"path,omitempty"`
	MimeType     string `json:"mime_type,omitempty"`
	Size         int64  `json:"size,omitempty"`
	SHA256       string `json:"sha256"`
	Detail       string `json:"detail,omitempty"`
	Filename     string `json:"filename,omitempty"`
	Width        int    `json:"width,omitempty"`
	Height       int    `json:"height,omitempty"`
}

func CloneRefs(refs []Ref) []Ref {
	if len(refs) == 0 {
		return nil
	}
	out := make([]Ref, len(refs))
	copy(out, refs)
	return out
}
