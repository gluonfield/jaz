package acpadapter

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	archiveDownloadTimeout = 10 * time.Minute
	archiveMaxBytes        = 512 << 20
	archiveRangeBytes      = 1 << 20
	archiveMinRangeBytes   = 64 << 10
	archiveRangeWorkers    = 16
	archiveRangeTimeout    = time.Minute
	archiveUserAgent       = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

var errArchiveRangesUnavailable = errors.New("adapter archive ranges unavailable")

func (m *Manager) download(ctx context.Context, spec adapterSpec) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, archiveDownloadTimeout)
	defer cancel()

	client := &http.Client{Transport: m.transport}
	response, err := requestArchive(ctx, client, spec.URL, "")
	if err != nil {
		return nil, err
	}
	total := response.ContentLength
	if response.StatusCode == http.StatusOK && total > archiveRangeBytes && total <= archiveMaxBytes &&
		strings.EqualFold(response.Header.Get("Accept-Ranges"), "bytes") {
		// Use the final asset URL for the ranges. A fresh full request can
		// still work if a proxy advertises ranges and then rejects them.
		response.Body.Close()
		body, rangeErr := m.downloadRanges(ctx, spec, response.Request.URL.String(), total)
		if !errors.Is(rangeErr, errArchiveRangesUnavailable) {
			return body, rangeErr
		}
		m.setStatus(spec.Adapter, activeStatus(spec, StageDownloading))
		response, err = requestArchive(ctx, client, spec.URL, "")
		if err != nil {
			return nil, err
		}
	}
	defer response.Body.Close()
	return m.readArchive(spec, response)
}

func requestArchive(ctx context.Context, client *http.Client, address, byteRange string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	if byteRange != "" {
		request.Header.Set("Range", byteRange)
	}
	request.Header.Set("Accept-Encoding", "identity")
	request.Header.Set("User-Agent", archiveUserAgent)
	response, err := client.Do(request)
	if err != nil {
		// A release redirect can carry a signed URL.
		var requestErr *url.Error
		if errors.As(err, &requestErr) {
			err = requestErr.Err
		}
		return nil, fmt.Errorf("request adapter archive: %w", err)
	}
	return response, nil
}

func (m *Manager) readArchive(spec adapterSpec, response *http.Response) ([]byte, error) {
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("download adapter: %s", response.Status)
	}
	total := max(response.ContentLength, 0)
	if total > archiveMaxBytes {
		return nil, fmt.Errorf("adapter archive exceeds %d bytes", archiveMaxBytes)
	}
	m.advanceDownload(spec.Adapter, 0, total)
	var body bytes.Buffer
	reader := io.LimitReader(response.Body, archiveMaxBytes+1)
	buffer := make([]byte, 32*1024)
	for {
		count, err := reader.Read(buffer)
		if body.Len()+count > archiveMaxBytes {
			return nil, fmt.Errorf("adapter archive exceeds %d bytes", archiveMaxBytes)
		}
		if count > 0 {
			body.Write(buffer[:count])
			m.advanceDownload(spec.Adapter, int64(count), total)
		}
		if err == io.EOF {
			return body.Bytes(), nil
		}
		if err != nil {
			return nil, err
		}
	}
}

func (m *Manager) downloadRanges(ctx context.Context, spec adapterSpec, address string, total int64) ([]byte, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	body := make([]byte, total)
	m.advanceDownload(spec.Adapter, 0, total)
	progress := func(count int64) { m.advanceDownload(spec.Adapter, count, total) }
	var next atomic.Int64
	var workers sync.WaitGroup
	for range min(archiveRangeWorkers, (total+archiveRangeBytes-1)/archiveRangeBytes) {
		workers.Go(func() {
			// A shared HTTP/2 connection would pace every range at the same rate.
			client := &http.Client{Transport: m.transport.Clone()}
			defer client.CloseIdleConnections()
			for ctx.Err() == nil {
				start := next.Add(archiveRangeBytes) - archiveRangeBytes
				if start >= total {
					return
				}
				end := min(start+archiveRangeBytes, total)
				if err := downloadRange(ctx, client, address, start, total, body[start:end], progress); err != nil {
					cancel(fmt.Errorf("download adapter bytes %d-%d: %w", start, end-1, err))
					return
				}
			}
		})
	}
	workers.Wait()
	if err := context.Cause(ctx); err != nil {
		return nil, err
	}
	return body, nil
}

func downloadRange(ctx context.Context, client *http.Client, address string, start, total int64, part []byte, progress func(int64)) error {
	window := len(part)
	failures := 0
	for len(part) > 0 {
		if failures > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Duration(failures) * time.Second):
			}
		}
		attempt, cancel := context.WithTimeout(ctx, archiveRangeTimeout)
		received, err := readRange(attempt, client, address, start, total, part[:min(window, len(part))], progress)
		cancel()
		start += int64(received)
		part = part[received:]
		if received > 0 {
			failures = 0
		}
		if err == nil {
			continue
		}
		if errors.Is(err, errArchiveRangesUnavailable) {
			return err
		}
		if received == 0 {
			failures++
			if failures == 5 {
				return err
			}
		}
		// Retain validated bytes and vary both the connection and request size
		// if a slow or stalled range needs another attempt.
		client.CloseIdleConnections()
		if errors.Is(err, context.DeadlineExceeded) || failures > 1 {
			window = max(archiveMinRangeBytes, window/2)
		}
	}
	return nil
}

func readRange(ctx context.Context, client *http.Client, address string, start, total int64, part []byte, progress func(int64)) (int, error) {
	end := start + int64(len(part)) - 1
	byteRange := fmt.Sprintf("bytes=%d-%d", start, end)
	contentRange := fmt.Sprintf("bytes %d-%d/%d", start, end, total)
	response, err := requestArchive(ctx, client, address, byteRange)
	if err != nil {
		return 0, err
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status == http.StatusRequestTimeout || status == http.StatusTooManyRequests ||
		(status >= 500 && status != http.StatusNotImplemented) {
		return 0, fmt.Errorf("download adapter range: %s", response.Status)
	}
	if status != http.StatusPartialContent || response.Header.Get("Content-Range") != contentRange {
		return 0, fmt.Errorf("%w: %s, Content-Range %q", errArchiveRangesUnavailable, response.Status, response.Header.Get("Content-Range"))
	}
	if length := response.ContentLength; length >= 0 && length != int64(len(part)) {
		return 0, fmt.Errorf("%w: invalid archive range length %d", errArchiveRangesUnavailable, length)
	}
	received, err := io.ReadFull(progressReader{response.Body, progress}, part)
	if err != nil || response.ContentLength >= 0 {
		return received, err
	}
	var extra [1]byte
	count, err := io.ReadFull(response.Body, extra[:])
	if err == io.EOF {
		return received, nil
	}
	progress(-int64(received))
	if count > 0 {
		return 0, fmt.Errorf("%w: archive range body is too long", errArchiveRangesUnavailable)
	}
	return 0, fmt.Errorf("read end of archive range: %w", err)
}

type progressReader struct {
	io.Reader
	progress func(int64)
}

func (r progressReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	if n > 0 {
		r.progress(int64(n))
	}
	return n, err
}
