package protocoltest

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/gluonfield/jaz/protocol"
)

func Reconnect(t testing.TB, path string, request func(string, string, string, int) []byte) {
	t.Helper()
	type page struct {
		protocol.HistoryCursor
		protocol.HistoryValidators
		Session struct {
			Title string `json:"title"`
		} `json:"session"`
	}
	read := func(query string) page {
		t.Helper()
		var p page
		if err := json.Unmarshal(request("GET", path+"/messages"+query, "", 200), &p); err != nil {
			t.Fatal(err)
		}
		if p.HistoryRevision <= 0 || p.HistoryView == "" || p.ReplayCursor > p.ServerHead {
			t.Fatalf("invalid checkpoint %+v", p)
		}
		return p
	}
	last := read("?limit=1")
	if !last.HasEarlier || last.ReplayCursor != last.ServerHead || last.OldestSeq <= 0 {
		t.Fatalf("latest page %+v", last)
	}
	previous := read(fmt.Sprintf("?before_seq=%d&history_revision=%d", last.OldestSeq, last.HistoryRevision))
	if previous.ReplayCursor <= 0 || previous.ReplayCursor >= last.OldestSeq || previous.HistoryRevision != last.HistoryRevision {
		t.Fatalf("overlapping windows %+v and %+v", previous, last)
	}
	delta := fmt.Sprintf("?after_seq=%d&history_revision=%d", last.ReplayCursor, last.HistoryRevision)
	request("PATCH", path, `{"title":"Checked on another device"}`, 200)
	renamed := read(delta + "&history_view=" + last.HistoryView)
	full := read("")
	if full.Session.Title != "Checked on another device" || renamed.Session != full.Session || renamed.HistoryView == last.HistoryView || renamed.ReplayCursor != full.ReplayCursor {
		t.Fatalf("metadata after reconnect %+v, reload %+v", renamed, full)
	}
	request("GET", path+"/messages"+fmt.Sprintf("?after_seq=%d&history_revision=%d&history_view=%s", full.ReplayCursor, full.HistoryRevision, full.HistoryView), "", 304)
	request("GET", path+"/messages"+delta+"&before_seq=1", "", 400)
}
