package acpadapter

import (
	"bytes"
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"
)

func TestResolveAdapterDownloadsRangesConcurrentlyAndRetries(t *testing.T) {
	payload := make([]byte, 2*archiveRangeBytes+123)
	rand.Read(payload)
	body := testTarball(t, map[string]string{"tool": string(payload)})
	firstRange := fmt.Sprintf("bytes=0-%d", archiveRangeBytes-1)
	secondRange := fmt.Sprintf("bytes=%d-%d", archiveRangeBytes, 2*archiveRangeBytes-1)
	secondRetried := make(chan struct{})
	peers := make(chan string, 2)
	var attempts atomic.Int32
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			http.Error(w, "HTTP/2 required", http.StatusHTTPVersionNotSupported)
			return
		}
		switch r.Header.Get("Range") {
		case firstRange:
			select {
			case peers <- r.RemoteAddr:
			default:
			}
			select {
			case <-secondRetried:
			case <-r.Context().Done():
				return
			}
		case secondRange:
			switch attempts.Add(1) {
			case 1:
				http.Error(w, "retry this part", http.StatusServiceUnavailable)
				return
			case 2:
				select {
				case peers <- r.RemoteAddr:
				default:
				}
				close(secondRetried)
			}
		}
		http.ServeContent(w, r, "adapter.tgz", time.Time{}, bytes.NewReader(body))
	}))
	server.EnableHTTP2 = true
	server.StartTLS()
	t.Cleanup(server.Close)

	manager := testManager(t, t.TempDir(), server, "claude", manifestAsset{
		URL: server.URL + "/adapter.tgz", SHA256: sha256Hex(body), Binary: "tool",
	})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	launch, err := manager.ResolveAdapter(ctx, "claude")
	if err != nil {
		t.Fatal(err)
	}
	installed, err := os.ReadFile(launch.Command)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(payload, installed) {
		t.Fatal("installed binary differs from the archive")
	}
	if attempts.Load() != 2 {
		t.Fatalf("attempts for interrupted range = %d, want 2", attempts.Load())
	}
	if len(peers) != 2 {
		t.Fatal("both range requests must reach the server")
	}
	first := <-peers
	second := <-peers
	if first == second {
		t.Fatal("parallel ranges shared a connection")
	}
}

func TestResolveAdapterFallsBackWhenRangesAreRejected(t *testing.T) {
	payload := make([]byte, archiveRangeBytes+123)
	rand.Read(payload)
	body := testTarball(t, map[string]string{"tool": string(payload)})
	var fullRequests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") != "" {
			http.Error(w, "range unavailable", http.StatusRequestedRangeNotSatisfiable)
			return
		}
		fullRequests.Add(1)
		w.Header().Set("Accept-Ranges", "bytes")
		http.ServeContent(w, r, "adapter.tgz", time.Time{}, bytes.NewReader(body))
	}))
	t.Cleanup(server.Close)

	manager := testManager(t, t.TempDir(), server, "claude", manifestAsset{
		URL: server.URL + "/adapter.tgz", SHA256: sha256Hex(body), Binary: "tool",
	})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := manager.Prepare(ctx, "claude"); err != nil {
		t.Fatal(err)
	}
	if count := fullRequests.Load(); count != 2 || manager.Status("claude").State != StateReady {
		t.Fatalf("full archive requests = %d, adapter status = %s", count, manager.Status("claude").State)
	}
}

func TestResolveAdapterReportsPartialRangeProgress(t *testing.T) {
	payload := make([]byte, archiveRangeBytes+123)
	rand.Read(payload)
	body := testTarball(t, map[string]string{"tool": string(payload)})
	chunk := archiveRangeBytes / 4
	firstRange := fmt.Sprintf("bytes=0-%d", archiveRangeBytes-1)
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Header.Get("Range") {
		case "":
			http.ServeContent(w, r, "adapter.tgz", time.Time{}, bytes.NewReader(body))
		case firstRange:
			w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-%d/%d", archiveRangeBytes-1, len(body)))
			w.Header().Set("Content-Length", fmt.Sprint(archiveRangeBytes))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(body[:chunk])
			w.(http.Flusher).Flush()
			select {
			case <-release:
				_, _ = w.Write(body[chunk:archiveRangeBytes])
			case <-r.Context().Done():
			}
		default:
			select {
			case <-release:
				http.ServeContent(w, r, "adapter.tgz", time.Time{}, bytes.NewReader(body))
			case <-r.Context().Done():
			}
		}
	}))
	defer server.Close()
	manager := testManager(t, t.TempDir(), server, "codex", manifestAsset{
		URL: server.URL, SHA256: sha256Hex(body), Binary: "tool",
	})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- manager.Prepare(ctx, "codex") }()
	ticker := time.NewTicker(5 * time.Millisecond)
	defer ticker.Stop()
	for {
		status := manager.Status("codex")
		if status.BytesDownloaded == int64(chunk) && status.BytesTotal == int64(len(body)) {
			break
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			t.Fatalf("partial range progress = %#v", status)
		}
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestResolveAdapterResumesAndShrinksInterruptedRange(t *testing.T) {
	payload := make([]byte, archiveRangeBytes+123)
	rand.Read(payload)
	body := testTarball(t, map[string]string{"tool": string(payload)})
	half := archiveRangeBytes / 2
	received := half / 4
	fullRange := fmt.Sprintf("bytes=0-%d", archiveRangeBytes-1)
	halfRange := fmt.Sprintf("bytes=0-%d", half-1)
	resumedRange := fmt.Sprintf("bytes=%d-%d", received, received+half-1)
	var resumed atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var end, prefix int
		switch r.Header.Get("Range") {
		case fullRange:
			end = archiveRangeBytes
		case halfRange:
			end = half
			prefix = received
		case resumedRange:
			resumed.Store(true)
		}
		if end > 0 {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-%d/%d", end-1, len(body)))
			w.Header().Set("Content-Length", fmt.Sprint(end))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(body[:prefix])
			return
		}
		http.ServeContent(w, r, "adapter.tgz", time.Time{}, bytes.NewReader(body))
	}))
	t.Cleanup(server.Close)

	manager := testManager(t, t.TempDir(), server, "claude", manifestAsset{
		URL: server.URL + "/adapter.tgz", SHA256: sha256Hex(body), Binary: "tool",
	})
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	if err := manager.Prepare(ctx, "claude"); err != nil {
		t.Fatal(err)
	}
	if !resumed.Load() {
		t.Fatalf("adapter never resumed the shortened range at byte %d", received)
	}
}
