package acpadapter

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	archiveDownloadTimeout = 10 * time.Minute
	archiveMaxBytes        = 512 << 20
	archiveRangeBytes      = 1 << 20
	archiveRangeWorkers    = 16
	archiveRangeTimeout    = time.Minute
	archiveUserAgent       = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

func (m *Manager) download(ctx context.Context, spec adapterSpec) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, archiveDownloadTimeout)
	defer cancel()

	response, err := requestArchive(ctx, m.client, spec.URL, "bytes=0-0")
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusOK:
		return m.readArchive(spec, response)
	case http.StatusPartialContent:
		total, err := archiveSize(response.Header.Get("Content-Range"))
		if err != nil {
			return nil, err
		}
		// The final URL avoids repeating the release redirect for every range.
		_, err = io.CopyN(io.Discard, response.Body, 1)
		if err != nil {
			return nil, err
		}
		return m.downloadRanges(ctx, spec, response.Request.URL.String(), total)
	default:
		return nil, fmt.Errorf("download adapter: %s", response.Status)
	}
}

func requestArchive(ctx context.Context, client *http.Client, address, byteRange string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Range", byteRange)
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
	total := max(response.ContentLength, 0)
	if total > archiveMaxBytes {
		return nil, fmt.Errorf("adapter archive exceeds %d bytes", archiveMaxBytes)
	}
	m.advanceDownload(spec, 0, total)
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
			m.advanceDownload(spec, int64(count), total)
		}
		if err == io.EOF {
			return body.Bytes(), nil
		}
		if err != nil {
			return nil, err
		}
	}
}

func archiveSize(contentRange string) (int64, error) {
	size, found := strings.CutPrefix(contentRange, "bytes 0-0/")
	total, err := strconv.ParseInt(size, 10, 64)
	if !found || err != nil || total <= 0 || total > archiveMaxBytes {
		return 0, fmt.Errorf("invalid adapter archive Content-Range %q", contentRange)
	}
	return total, nil
}

func (m *Manager) downloadRanges(ctx context.Context, spec adapterSpec, address string, total int64) ([]byte, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	body := make([]byte, total)
	m.advanceDownload(spec, 0, total)
	var next atomic.Int64
	var workers sync.WaitGroup
	for range min(archiveRangeWorkers, (total+archiveRangeBytes-1)/archiveRangeBytes) {
		workers.Go(func() {
			client := rangeClient(m.client)
			defer client.CloseIdleConnections()
			for ctx.Err() == nil {
				start := next.Add(archiveRangeBytes) - archiveRangeBytes
				if start >= total {
					return
				}
				end := min(start+archiveRangeBytes, total)
				if err := downloadRange(ctx, client, address, start, total, body[start:end]); err != nil {
					cancel(fmt.Errorf("download adapter bytes %d-%d: %w", start, end-1, err))
					return
				}
				m.advanceDownload(spec, end-start, total)
			}
		})
	}
	workers.Wait()
	if err := context.Cause(ctx); err != nil {
		return nil, err
	}
	return body, nil
}

// Independent connection pools prevent one throttled HTTP/2 connection from pacing every range.
func rangeClient(base *http.Client) *http.Client {
	client := *base
	transport := base.Transport
	if transport == nil {
		transport = http.DefaultTransport
	}
	if pooled, ok := transport.(*http.Transport); ok {
		client.Transport = pooled.Clone()
	}
	return &client
}

func downloadRange(ctx context.Context, client *http.Client, address string, start, total int64, part []byte) error {
	end := start + int64(len(part)) - 1
	byteRange := fmt.Sprintf("bytes=%d-%d", start, end)
	contentRange := fmt.Sprintf("bytes %d-%d/%d", start, end, total)
	var err error
	for range 3 {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		attempt, cancel := context.WithTimeout(ctx, archiveRangeTimeout)
		err = readRange(attempt, client, address, byteRange, contentRange, part)
		cancel()
		if err == nil {
			return nil
		}
	}
	return err
}

func readRange(ctx context.Context, client *http.Client, address, byteRange, contentRange string, part []byte) error {
	response, err := requestArchive(ctx, client, address, byteRange)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusPartialContent || response.Header.Get("Content-Range") != contentRange {
		return fmt.Errorf("unexpected archive range response: %s, Content-Range %q", response.Status, response.Header.Get("Content-Range"))
	}
	_, err = io.ReadFull(response.Body, part)
	if err != nil {
		return err
	}
	var extra [1]byte
	if _, err = io.ReadFull(response.Body, extra[:]); err != io.EOF {
		return fmt.Errorf("invalid archive range body length")
	}
	return nil
}
