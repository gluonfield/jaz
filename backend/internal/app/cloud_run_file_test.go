package app

import (
	"bytes"
	"io"
	"net/http"
	"os"
	"strconv"
	"testing"
	"time"
)

func TestDesktopOpensCloudPPTXAttachment(t *testing.T) {
	deck, err := os.ReadFile("../../../frontend/scripts/browser-smoke/fixtures/yield.pptx")
	if err != nil {
		t.Fatal(err)
	}
	const path = "/v1/runs/run/files/Board%20deck.pptx"
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer cloud-token" || r.URL.Query().Has("ticket") || r.URL.Query().Get("input_id") != "original" {
			t.Error("expected Cloud credentials and the original upload ID without the Desktop ticket")
		}
		http.Redirect(w, r, "/object", http.StatusFound)
	})
	mux.HandleFunc("GET /object", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="Board deck.pptx"`)
		w.Header().Set("ETag", `"deck"`)
		http.ServeContent(w, r, "Board deck.pptx", time.Unix(1800000000, 0), bytes.NewReader(deck))
	})
	desktop, ticket := cloudDesktopWithTicket(t, mux)
	target := desktop.URL + path + ticket + "&input_id=original"
	invalid, err := desktop.Client().Get(target + "&broken=%zz")
	if err != nil {
		t.Fatal(err)
	}
	invalid.Body.Close()
	if invalid.StatusCode != http.StatusBadRequest {
		t.Errorf("malformed query could fall back to the newest upload: %d", invalid.StatusCode)
	}
	for _, tc := range []struct {
		byteRange, ifRange, contentRange string
		status                           int
		want                             []byte
	}{
		{"", "", "", http.StatusOK, deck},
		{"bytes=0-0", `"older"`, "", http.StatusOK, deck},
		{"bytes=0-0", `"deck"`, "bytes 0-0/" + strconv.Itoa(len(deck)), http.StatusPartialContent, deck[:1]},
	} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, target, nil)
		if err != nil {
			t.Fatal(err)
		}
		if tc.byteRange != "" {
			req.Header.Set("Range", tc.byteRange)
			req.Header.Set("If-Range", tc.ifRange)
		}
		res, err := desktop.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || res.StatusCode != tc.status || !bytes.Equal(got, tc.want) {
			t.Errorf("Range %q: status %d, %d of %d bytes, read error %v", tc.byteRange, res.StatusCode, len(got), len(tc.want), err)
		}
		if res.ContentLength != int64(len(tc.want)) || res.Header.Get("Content-Range") != tc.contentRange || res.Header.Get("ETag") != `"deck"` || res.Header.Get("Last-Modified") == "" {
			t.Errorf("Range %q: incorrect file metadata %v", tc.byteRange, res.Header)
		}
	}
}
