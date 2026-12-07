package cloudsync

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strconv"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

const (
	historyPageLimit  = "200"
	latestHistoryPage = -1
)

// The mirror stores Cloud's wire pages intact. The renderer applies the same
// projection and reaction updates whether a page came from SQLite or Cloud.
func (s *Service) ProxyThreadHistory(w http.ResponseWriter, r *http.Request) bool {
	query := r.URL.Query()
	preferMirror := query.Get("prefer_mirror") == "1"
	query.Del("prefer_mirror")
	r.URL.RawQuery = query.Encode()
	gen := s.currentGeneration()
	prepared, handled := s.prepareProxy(w, r, false)
	if prepared == nil {
		return handled
	}
	if !s.isGeneration(gen) {
		writeProxyJSONError(w, http.StatusConflict, ErrWorkspaceChanged.Error())
		return true
	}

	threadID := r.PathValue("id")
	accountID := prepared.acc.ID
	after := int64(latestHistoryPage)
	mirrorable := query.Get("limit") == historyPageLimit && !query.Has("before_seq")
	if query.Has("after_seq") {
		var err error
		after, err = strconv.ParseInt(query.Get("after_seq"), 10, 64)
		mirrorable = mirrorable && err == nil && after >= 0
	}
	if preferMirror && mirrorable && after == latestHistoryPage && s.serveThreadHistoryMirror(w, r, accountID, threadID, gen) {
		return true
	}
	return s.forwardProxy(w, r, prepared, func(resp *http.Response) {
		switch resp.StatusCode {
		case http.StatusOK:
			if mirrorable {
				s.mirrorHistoryResponse(r, resp, accountID, threadID, gen, after)
			}
		case http.StatusForbidden, http.StatusNotFound:
			_ = s.persistSync(gen, func() error { return s.store.DeleteCloudHistoryPages(r.Context(), accountID, threadID, 0) })
		case http.StatusConflict:
			if revision, _ := strconv.ParseInt(query.Get("history_revision"), 10, 64); mirrorable && after >= 0 && revision > 0 {
				_ = s.persistSync(gen, func() error { return s.store.DeleteCloudHistoryPages(r.Context(), accountID, threadID, revision) })
			}
		}
	})
}

func (s *Service) serveThreadHistoryMirror(w http.ResponseWriter, r *http.Request, accountID, threadID string, gen uint64) bool {
	pages, err := s.store.ListCloudHistoryPages(r.Context(), accountID, threadID)
	if err != nil || len(pages) == 0 || pages[0].AfterSeq != latestHistoryPage {
		return false
	}
	if !s.isGeneration(gen) {
		writeProxyJSONError(w, http.StatusConflict, ErrWorkspaceChanged.Error())
		return true
	}
	base := pages[0]
	bytes := 0
	for _, page := range pages {
		bytes += len(page.Body)
	}
	checkpoint := len(pages) >= storage.CloudHistoryMirrorMaxPages || bytes >= storage.CloudHistoryMirrorMaxBytes
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, no-store")
	_, _ = io.WriteString(w, `{"checkpoint":`+strconv.FormatBool(checkpoint)+`,"pages":[`)
	_, _ = w.Write(base.Body)
	cursor := base.ReplayCursor
	for _, page := range pages[1:] {
		if page.HistoryRevision == base.HistoryRevision && page.AfterSeq == cursor {
			_, _ = io.WriteString(w, ",")
			_, _ = w.Write(page.Body)
			cursor = page.ReplayCursor
		}
	}
	_, _ = io.WriteString(w, "]}")
	return true
}

func (s *Service) mirrorHistoryResponse(r *http.Request, resp *http.Response, accountID, threadID string, gen uint64, after int64) {
	// Large presentations still pass through the proxy in full.
	body, err := io.ReadAll(io.LimitReader(resp.Body, storage.CloudHistoryMirrorMaxBytes+1))
	resp.Body = struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader(body), resp.Body), resp.Body}
	if err != nil || len(body) > storage.CloudHistoryMirrorMaxBytes {
		return
	}
	var meta struct {
		protocol.HistoryCursor
		ReplayCursor *int64 `json:"replay_cursor"`
	}
	if json.Unmarshal(body, &meta) != nil || meta.ReplayCursor == nil || *meta.ReplayCursor < max(after, 0) || meta.HistoryRevision <= 0 {
		return
	}
	if err := s.persistSync(gen, func() error {
		return s.store.SaveCloudHistoryPage(r.Context(), accountID, threadID, storage.CloudHistoryPage{
			AfterSeq: after, ReplayCursor: *meta.ReplayCursor, HistoryRevision: meta.HistoryRevision, Body: body,
		})
	}); err != nil && r.Context().Err() == nil {
		s.log.Debug("mirror cloud history page", "error", err)
	}
}
