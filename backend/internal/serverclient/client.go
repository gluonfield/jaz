package serverclient

import (
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/serverconfig"
)

type Connection struct {
	URL string
	Key string
}

func ParseConnection(raw string) (Connection, error) {
	u, err := url.Parse(serverconfig.DisplayAddr(raw))
	if err != nil {
		return Connection{}, err
	}
	key := strings.TrimSpace(u.Query().Get("key"))
	u.RawQuery = ""
	u.Fragment = ""
	if key == "" {
		key = strings.TrimSpace(os.Getenv("JAZ_API_KEY"))
	}
	return Connection{URL: strings.TrimRight(u.String(), "/"), Key: key}, nil
}

func HTTPClient(key string) *http.Client {
	if strings.TrimSpace(key) == "" {
		return http.DefaultClient
	}
	return &http.Client{Transport: authTransport{key: strings.TrimSpace(key), base: http.DefaultTransport}}
}

type authTransport struct {
	key  string
	base http.RoundTripper
}

func (t authTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	base := t.base
	if base == nil {
		base = http.DefaultTransport
	}
	if req.Header.Get("Authorization") != "" {
		return base.RoundTrip(req)
	}
	clone := req.Clone(req.Context())
	clone.Header.Set("Authorization", "Bearer "+t.key)
	return base.RoundTrip(clone)
}
