package server

import (
	"errors"
	"fmt"
	"mime"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Server) handleUploadAttachment(w http.ResponseWriter, r *http.Request, session storage.Session) {
	maxBytes := attachmentMaxBytes()
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes+(1<<20))
	if err := r.ParseMultipartForm(maxBytes); err != nil {
		writeError(w, http.StatusBadRequest, fmt.Errorf("invalid attachment upload: %w", err))
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, fmt.Errorf("file is required"))
		return
	}
	defer file.Close()

	attachment, err := s.storeAttachment(session.ID, header.Filename, header.Header.Get("Content-Type"), file, maxBytes)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, errAttachmentTooLarge) {
			status = http.StatusRequestEntityTooLarge
		}
		writeError(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, attachmentResponseFromStorage(attachment))
}

func (s *Server) handleAttachmentContent(w http.ResponseWriter, r *http.Request, session storage.Session, id string) {
	id = strings.TrimSpace(id)
	attachment, err := s.openStoredAttachment(session.ID, id)
	if err != nil {
		writeError(w, http.StatusNotFound, fmt.Errorf("attachment not found"))
		return
	}
	defer attachment.file.Close()
	ctype := attachmentContentType(attachment.Attachment)
	if ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	dispositionType := "attachment"
	if inlineAttachmentContentType(ctype) {
		dispositionType = "inline"
	}
	if disposition := mime.FormatMediaType(dispositionType, map[string]string{"filename": attachment.Name}); disposition != "" {
		w.Header().Set("Content-Disposition", disposition)
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, attachment.Name, attachment.info.ModTime(), attachment.file)
}

func attachmentContentType(attachment storage.Attachment) string {
	if ctype := strings.TrimSpace(attachment.MimeType); ctype != "" && !strings.EqualFold(ctype, "application/octet-stream") {
		return ctype
	}
	if byExt := mime.TypeByExtension(filepath.Ext(attachment.Name)); byExt != "" {
		return byExt
	}
	return strings.TrimSpace(attachment.MimeType)
}

func inlineAttachmentContentType(ctype string) bool {
	mediaType, _, err := mime.ParseMediaType(ctype)
	if err != nil {
		mediaType = ctype
	}
	switch strings.ToLower(strings.TrimSpace(mediaType)) {
	case "image/avif", "image/bmp", "image/gif", "image/heic", "image/heif", "image/jpeg", "image/png", "image/tiff", "image/webp":
		return true
	default:
		return false
	}
}
