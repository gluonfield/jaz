package server

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
)

// Prove the desktop and backend share a filesystem without exposing a path
// read. Only the digest of a dedicated temporary probe can be returned.
func handleFileRevealProof(w http.ResponseWriter, r *http.Request) {
	probe := r.PathValue("probe")
	if _, err := hex.DecodeString(probe); len(probe) != 32 || err != nil {
		http.NotFound(w, r)
		return
	}
	temp, err := os.OpenRoot(os.TempDir())
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer temp.Close()
	name := "jaz-file-access-" + probe
	dir, err := temp.Lstat(name)
	if err != nil || !dir.IsDir() {
		http.NotFound(w, r)
		return
	}
	root, err := temp.OpenRoot(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer root.Close()
	if opened, err := root.Stat("."); err != nil || !os.SameFile(dir, opened) {
		http.NotFound(w, r)
		return
	}
	var secret [32]byte
	file, info, err := openSessionFile(root, "probe", os.O_RDONLY)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	if info.Size() != int64(len(secret)) {
		http.NotFound(w, r)
		return
	}
	if _, err := io.ReadFull(file, secret[:]); err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprintf(w, "%x", sha256.Sum256(secret[:]))
}
