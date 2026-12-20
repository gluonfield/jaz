package acp

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// SetProviderRetryDelays shortens the waits before a failed turn's
// continuations for one test.
func SetProviderRetryDelays(t testing.TB, delays ...time.Duration) {
	previous := providerRetryDelays
	providerRetryDelays = delays
	t.Cleanup(func() { providerRetryDelays = previous })
}

// FakeAntigravity makes cfg's Antigravity account list the models in listing;
// an empty listing leaves its list unreadable.
func FakeAntigravity(t *testing.T, cfg *AgentConfig, listing string) {
	t.Helper()
	cfg.LoginBinDir = fakeAntigravityCLI(t)
	cfg.Env["JAZ_TEST_AGY_MODELS"] = cfg.LoginBinDir
	if listing == "" {
		return
	}
	if err := os.WriteFile(filepath.Join(cfg.LoginBinDir, "models"), []byte(listing), 0o600); err != nil {
		t.Fatal(err)
	}
}
