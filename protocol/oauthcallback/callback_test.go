package oauthcallback

import (
	"html"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCallbackPage(t *testing.T) {
	for _, tc := range []struct {
		status  int
		title   string
		message string
		close   bool
	}{
		{http.StatusOK, "GitHub Connected", "You can close this tab and return to Jaz.", true},
		{http.StatusForbidden, "Sign in to Jaz Cloud", "Authorization was rejected: </p><script>bad()</script>", false},
	} {
		t.Run(tc.title, func(t *testing.T) {
			w := httptest.NewRecorder()
			Write(w, tc.status, tc.title, tc.message)
			if w.Code != tc.status || w.Header().Get("Content-Type") != "text/html; charset=utf-8" {
				t.Fatalf("unexpected callback response: %d %v", w.Code, w.Header())
			}
			if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" {
				t.Fatalf("callback URL exposed by headers: %v", w.Header())
			}
			body := w.Body.String()
			if !strings.Contains(body, html.EscapeString(tc.title)) || !strings.Contains(body, html.EscapeString(tc.message)) {
				t.Fatal("callback title or message was lost or rendered as markup")
			}
			if strings.Contains(body, "<script>bad()") {
				t.Fatal("provider message became executable")
			}
			if tc.close != strings.Contains(body, "window.close()") {
				t.Fatal("wrong auto-close behavior")
			}
		})
	}
}
