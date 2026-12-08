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
	root, err := temp.OpenRoot("jaz-file-access-" + probe)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer root.Close()
	file, info, err := openSessionFile(root, "probe", os.O_RDONLY)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	var secret [32]byte
	if _, err := io.ReadFull(file, secret[:]); info.Size() != int64(len(secret)) || err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprintf(w, "%x", sha256.Sum256(secret[:]))
}
