package oauthcallback

import (
	"crypto/rand"
	"embed"
	"encoding/base64"
	"html/template"
	"net/http"
)

// The PNGs are Home's PixelWordmark canvas exports for "jaz" in the two
// default themes. Inter is the renderer's @fontsource-variable/inter Latin face.
//
//go:embed page.html horizon.js *.png *.woff2 Inter-LICENSE.txt
var files embed.FS

var page = loadPage()

func loadPage() *template.Template {
	t := template.Must(template.ParseFS(files, "page.html", "horizon.js", "Inter-LICENSE.txt"))
	for _, name := range []string{"inter-latin-wght-normal.woff2", "jaz-light.png", "jaz-dark.png"} {
		data, err := files.ReadFile(name)
		if err != nil {
			panic(err)
		}
		template.Must(t.New(name).Parse(base64.StdEncoding.EncodeToString(data)))
	}
	return t
}

func Connected(w http.ResponseWriter) {
	Write(w, http.StatusOK, "Connected", "You can close this tab and return to Jaz.")
}

func Failed(w http.ResponseWriter, status int, message string) {
	Write(w, status, "Connection failed", message)
}

func Write(w http.ResponseWriter, status int, title, message string) {
	nonce := rand.Text()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'; img-src data:; font-src data:")
	w.WriteHeader(status)
	_ = page.Execute(w, struct {
		Title, Message, Nonce string
		Success               bool
	}{title, message, nonce, status == http.StatusOK})
}
