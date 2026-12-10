package acpadapter

import (
	"os"
	"strings"
	"testing"
)

func TestUpgradeInstalledReplacesThePinAndKeepsTheOldBundle(t *testing.T) {
	oldBody := testTarball(t, map[string]string{"tool": "old"})
	newBody := testTarball(t, map[string]string{"new-tool": "new"})
	oldServer := archiveServer(t, "/old.tgz", oldBody)
	newServer := archiveServer(t, "/new.tgz", newBody)
	root := t.TempDir()
	old := testManager(t, root, oldServer, "codex", manifestAsset{
		URL: oldServer.URL + "/old.tgz", SHA256: sha256Hex(oldBody), Binary: "tool",
	})
	previous, err := old.ResolveAdapter(t.Context(), "codex")
	if err != nil {
		t.Fatal(err)
	}

	for _, installed := range []bool{false, true} {
		installRoot := root
		if !installed {
			installRoot = t.TempDir()
		}
		next := testManager(t, installRoot, newServer, "codex", manifestAsset{
			URL: newServer.URL + "/new.tgz", SHA256: sha256Hex(newBody), Binary: "new-tool",
		})
		pin := next.manifest.Adapters["codex"]
		pin.Version = "2.0.0"
		next.manifest.Adapters["codex"] = pin
		if queued, err := next.QueueUpgrade("codex"); err != nil || queued != installed {
			t.Fatalf("queue upgrade = %t, %v, previous install = %t", queued, err, installed)
		}
		status := next.Status("codex")
		if !installed {
			if status.State != StateMissing {
				t.Fatalf("fresh adapter status = %#v", status)
			}
			continue
		}
		if status.State != StateDownloading || status.Stage != StageQueued || status.Version != pin.Version {
			t.Fatalf("queued adapter status = %#v", status)
		}
		if queued, err := next.QueueUpgrade("codex"); err != nil || queued {
			t.Fatalf("duplicate upgrade = %t, %v", queued, err)
		}
		if err := next.Prepare(t.Context(), "codex"); err != nil {
			t.Fatal(err)
		}
		status = next.Status("codex")
		if status.State != StateReady || status.Version != pin.Version {
			t.Fatalf("upgraded adapter status = %#v", status)
		}
		if got, err := os.ReadFile(status.Path); err != nil || string(got) != "new" {
			t.Fatalf("new bundle = %q, %v", got, err)
		}
	}
	if got, err := os.ReadFile(previous.Command); err != nil || string(got) != "old" {
		t.Fatalf("old bundle = %q, %v", got, err)
	}

	broken := testManager(t, root, newServer, "codex", manifestAsset{
		URL: newServer.URL + "/new.tgz", SHA256: strings.Repeat("0", 64), Binary: "new-tool",
	})
	pin := broken.manifest.Adapters["codex"]
	pin.Version = "3.0.0"
	broken.manifest.Adapters["codex"] = pin
	if queued, err := broken.QueueUpgrade("codex"); err != nil || !queued {
		t.Fatalf("queue broken upgrade = %t, %v", queued, err)
	}
	if err := broken.Prepare(t.Context(), "codex"); err == nil {
		t.Fatal("expected checksum error")
	}
	if status := broken.Status("codex"); status.State != StateFailed {
		t.Fatalf("failed adapter status = %#v", status)
	}
	if _, err := os.Stat(previous.Command); err != nil {
		t.Fatalf("failed update removed the old bundle: %v", err)
	}
}
