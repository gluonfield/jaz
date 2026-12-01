package httpapi

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// QueryBool reads an optional boolean query parameter, false when absent.
func QueryBool(r *http.Request, name string) (bool, error) {
	value := r.URL.Query().Get(name)
	if value == "" {
		return false, nil
	}
	b, err := strconv.ParseBool(value)
	if err != nil {
		return false, fmt.Errorf("%s must be a boolean", name)
	}
	return b, nil
}

func RequestBaseURL(r *http.Request) string {
	var host, proto string
	if LoopbackRequest(r) {
		host = firstHeaderValue(r.Header.Get("X-Forwarded-Host"))
		proto = strings.ToLower(firstHeaderValue(r.Header.Get("X-Forwarded-Proto")))
	}
	if host == "" {
		host = strings.TrimSpace(r.Host)
	}
	if host == "" {
		return ""
	}
	if proto != "http" && proto != "https" {
		proto = "http"
		if r.TLS != nil {
			proto = "https"
		}
	}
	return proto + "://" + host
}

func TrustedLocalRequest(r *http.Request) bool {
	if !LoopbackRequest(r) {
		return false
	}
	host := (&url.URL{Host: r.Host}).Hostname()
	if host != "localhost" && host != "127.0.0.1" && host != "::1" {
		return false
	}
	for _, name := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "CF-Connecting-IP"} {
		if r.Header.Get(name) != "" {
			return false
		}
	}
	return true
}

func LoopbackRequest(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func firstHeaderValue(value string) string {
	part, _, _ := strings.Cut(value, ",")
	return strings.TrimSpace(part)
}
