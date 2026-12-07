package protocol

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
)

// HistoryCursor separates the durable head from the part of the journal a page
// covers. HistoryRevision changes when a rewrite invalidates existing pages.
type HistoryCursor struct {
	OldestSeq       int64 `json:"oldest_seq"`
	ServerHead      int64 `json:"server_head_seq"`
	ReplayCursor    int64 `json:"replay_cursor"`
	HistoryRevision int64 `json:"history_revision"`
	HasEarlier      bool  `json:"has_earlier"`
}

type HistoryValidators struct {
	MetadataETag string `json:"metadata_etag"`
	HistoryView  string `json:"history_view"`
}

// Validators takes the public session metadata with its cursor fields excluded.
func (cursor HistoryCursor) Validators(metadata json.RawMessage) HistoryValidators {
	metadataHash := sha256.Sum256(metadata)
	return HistoryValidators{
		MetadataETag: fmt.Sprintf("\"%x\"", metadataHash),
		HistoryView:  fmt.Sprintf("%d-%x", cursor.HistoryRevision, metadataHash),
	}
}

// Window sets cursor bounds from the selected source records in ascending order,
// including records hidden by presentation. limited says the source has more rows.
func (cursor HistoryCursor) Window(seqs []int64, before int64, after *int64, limited bool) HistoryCursor {
	cursor.ReplayCursor = 0
	cursor.OldestSeq = 0
	cursor.HasEarlier = after == nil && limited
	if len(seqs) != 0 {
		cursor.OldestSeq = seqs[0]
		cursor.ReplayCursor = seqs[len(seqs)-1]
	}
	if before == 0 && (after == nil || !limited) {
		cursor.ReplayCursor = cursor.ServerHead
	}
	return cursor
}

// ProjectHistory emits journal operations for bounded pages, so a consumer can
// join overlapping windows by sequence before applying appends. A full page
// can safely collapse appends into replacements.
func ProjectHistory(events []Event, complete bool) []Event {
	if complete {
		events = CompactTranscript(events)
		for i := range events {
			if events[i].ProjectionKey != "" {
				events[i].ProjectionOp = ProjectionReplace
			}
		}
		return events
	}
	var annotator Annotator
	out := make([]Event, 0, len(events))
	for _, event := range events {
		out = append(out, annotator.Annotate(event))
	}
	return out
}
