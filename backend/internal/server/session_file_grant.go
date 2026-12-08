package server

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

const sessionFileGrantPurpose = "jaz-session-file-grant-v1:"

type sessionFileGrantKey struct{}

func rawSessionFileRef(r *http.Request) string {
	rest, ok := strings.CutPrefix(r.URL.Path, "/v1/sessions/")
	if !ok {
		return ""
	}
	session, action, _ := strings.Cut(rest, "/")
	if action != "file" || !rawSessionFileRequested(r) {
		return ""
	}
	return session
}

func (s *Server) authenticateSessionFileGrant(r *http.Request) *http.Request {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return nil
	}
	token := r.URL.Query().Get("grant")
	ref := rawSessionFileRef(r)
	if token == "" || ref == "" {
		return nil
	}
	claims, ok := parseFileGrant(s.assetGrantKey(), sessionFileGrantPurpose, token, time.Now())
	if !ok || claims.SessionID != ref || claims.Path != r.URL.Query().Get("path") {
		return nil
	}
	return r.WithContext(context.WithValue(r.Context(), sessionFileGrantKey{}, claims.SessionID))
}

func (s *Server) handleGrantSessionFile(w http.ResponseWriter, r *http.Request) {
	ref := r.PathValue("session")
	session, err := s.loadLocalSession(ref)
	if err != nil || session.ID != ref {
		writeError(w, http.StatusNotFound, storage.ErrSessionNotFound)
		return
	}
	path := r.URL.Query().Get("path")
	target, err := s.resolveSessionFileRead(session, path)
	if err != nil {
		writeSessionFileError(w, err)
		return
	}
	defer target.root.Close()
	file, _, err := target.openRead()
	if err != nil {
		writeSessionFileError(w, err)
		return
	}
	file.Close()
	token, expires, err := issueFileGrant(s.assetGrantKey(), sessionFileGrantPurpose, session.ID, path, time.Now())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, ResourceTicket{Token: token, ExpiresAt: expires})
}
