package protocol

// DeviceStageRequest transfers files from a granted directory directly to signed storage URLs.
type DeviceStageRequest struct {
	GrantID string            `json:"grant_id"`
	RunID   string            `json:"run_id"`
	Files   []StageFileTarget `json:"files"`
}

type StageFileTarget struct {
	RelPath       string            `json:"rel_path"`
	UploadURL     string            `json:"upload_url"`
	UploadHeaders map[string]string `json:"upload_headers,omitempty"`
	ContentType   string            `json:"content_type,omitempty"`
}

type StagedFile struct {
	RelPath     string `json:"rel_path"`
	SHA256      string `json:"sha256"`
	SizeBytes   int64  `json:"size_bytes"`
	MtimeMs     int64  `json:"mtime_ms"`
	ContentType string `json:"content_type,omitempty"`
}

type DeviceStageResponse struct {
	Files []StagedFile `json:"files"`
}
