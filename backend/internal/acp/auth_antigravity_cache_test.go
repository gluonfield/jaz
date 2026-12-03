package acp

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeAgy writes an executable named agy that records each invocation and exits
// with the given code, and returns the probe env pointing PATH/HOME at its dir.
func fakeAgy(t *testing.T, exitCode int) (map[string]string, string) {
	t.Helper()
	dir := t.TempDir()
	counter := filepath.Join(dir, "runs")
	agy := filepath.Join(dir, "agy")
	body := "#!/bin/sh\nprintf x >> " + counter + "\nexit " + strconv.Itoa(exitCode) + "\n"
	if err := os.WriteFile(agy, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	InvalidateAntigravityAuthCache()
	t.Cleanup(InvalidateAntigravityAuthCache)
	return map[string]string{"PATH": dir, "HOME": dir}, counter
}

func agyRuns(t *testing.T, counter string) int {
	t.Helper()
	runs, err := os.ReadFile(counter)
	if err != nil && !os.IsNotExist(err) {
		t.Fatalf("read counter: %v", err)
	}
	return len(strings.TrimSpace(string(runs)))
}

func TestAntigravityCLIAuthenticatedCachesSuccess(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake shell executable unsupported on windows")
	}
	env, counter := fakeAgy(t, 0)
	if !resolveAntigravityAuth(AgentAuthConfig{Mode: AuthModeAuto}, env).Authenticated || !resolveAntigravityAuth(AgentAuthConfig{Mode: AuthModeAuto}, env).Authenticated {
		t.Fatal("expected authenticated on both probes")
	}
	if got := agyRuns(t, counter); got != 1 {
		t.Fatalf("agy ran %d times, want 1 (second probe should hit cache)", got)
	}
}

// A signed-out result must never be cached: the login flow verifies auth right
// after writing the credential, and a cached "no" would report a false failure.
func TestAntigravityCLIAuthenticatedDoesNotCacheFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake shell executable unsupported on windows")
	}
	env, counter := fakeAgy(t, 1)
	if resolveAntigravityAuth(AgentAuthConfig{Mode: AuthModeAuto}, env).Authenticated || resolveAntigravityAuth(AgentAuthConfig{Mode: AuthModeAuto}, env).Authenticated {
		t.Fatal("expected not authenticated on both probes")
	}
	if got := agyRuns(t, counter); got != 2 {
		t.Fatalf("agy ran %d times, want 2 (failures must stay fresh)", got)
	}
}

func TestAntigravityAuthRetainsConnectionDuringProbeFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake shell executable unsupported on windows")
	}
	env, _ := fakeAgy(t, 0)
	path := filepath.Join(env["PATH"], "agy")
	auth := AgentAuthConfig{Mode: AuthModeAuto}
	if !resolveAntigravityAuth(auth, env).Authenticated {
		t.Fatal("initial native check did not confirm the connection")
	}
	antigravityProbes.Lock()
	entry := antigravityProbes.cache.catalogs[antigravityProbeKey(path, env)]
	entry.checkedAt = time.Now().Add(-antigravityProbeTTL)
	antigravityProbes.cache.catalogs[antigravityProbeKey(path, env)] = entry
	antigravityProbes.Unlock()

	writeFailure := func(stderr string) {
		t.Helper()
		body := "#!/bin/sh\nprintf '%s\\n' '" + stderr + "' >&2\nexit 1\n"
		if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeFailure("Error: request failed: i/o timeout")
	if !resolveAntigravityAuth(auth, env).Authenticated {
		t.Fatal("transient CLI failure hid the previous connection")
	}
	if _, err := antigravityModels(t.Context(), env); !errors.Is(err, errAntigravityProbeUnavailable) {
		t.Fatalf("model discovery returned %v, want a retryable probe error", err)
	}
	writeFailure("Error: Please sign in to view available models. Launch the CLI without arguments to sign in.")
	if got := resolveAntigravityAuth(auth, env); got.Authenticated || got.Reason != errAntigravitySignedOut.Error() {
		t.Fatalf("native sign-in requirement did not clear connection: %+v", got)
	}
	writeFailure("Error: request failed: i/o timeout")
	if got := resolveAntigravityAuth(auth, env); got.Authenticated || got.Reason != errAntigravityProbeUnavailable.Error() {
		t.Fatalf("cold failed probe reported a definitive result: %+v", got)
	}
}

func TestAntigravityCLIAuthenticatedSharesCatalogWithModelDiscovery(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake shell executable unsupported on windows")
	}
	dir := t.TempDir()
	counter := filepath.Join(dir, "runs")
	agy := filepath.Join(dir, "agy")
	body := "#!/bin/sh\nprintf x >> " + counter + "\nprintf 'gemini-4-neon-high\\tGemini 4 Neon (High)\\n'\nexit 0\n"
	if err := os.WriteFile(agy, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	InvalidateAntigravityAuthCache()
	t.Cleanup(InvalidateAntigravityAuthCache)
	env := map[string]string{"PATH": dir, "HOME": dir}
	if !resolveAntigravityAuth(AgentAuthConfig{Mode: AuthModeAuto}, env).Authenticated {
		t.Fatal("expected authenticated")
	}
	catalog, err := antigravityModels(t.Context(), env)
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog.Models) != 1 || catalog.Models[0].Value != "gemini-4-neon" {
		t.Fatalf("unexpected catalog: %+v", catalog)
	}
	if got := agyRuns(t, counter); got != 1 {
		t.Fatalf("agy ran %d times, want 1 (model discovery should reuse auth probe catalog)", got)
	}
	InvalidateAntigravityAuthCache()
	if _, err := antigravityModels(t.Context(), env); err != nil {
		t.Fatal(err)
	}
	if got := agyRuns(t, counter); got != 2 {
		t.Fatalf("agy ran %d times after invalidate, want 2", got)
	}
}

func TestAntigravityModelProbeSurvivesCallerCancellation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake shell executable unsupported on windows")
	}
	env, counter := fakeAgy(t, 0)
	path := filepath.Join(env["PATH"], "agy")
	body := `#!/bin/sh
printf x >> "$HOME/runs"
while [ ! -f "$HOME/release" ]; do /bin/sleep 0.01; done
printf 'gemini-4-neon-high\tGemini 4 Neon (High)\n'
`
	if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	release := func() error {
		return os.WriteFile(filepath.Join(env["HOME"], "release"), nil, 0o600)
	}
	defer release()

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	first := make(chan error, 1)
	go func() {
		_, err := antigravityModels(ctx, env)
		first <- err
	}()
	deadline := time.Now().Add(5 * time.Second)
	for agyRuns(t, counter) == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if agyRuns(t, counter) != 1 {
		t.Fatal("native model check did not start")
	}
	cancel()
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled model request returned %v", err)
	}
	if err := release(); err != nil {
		t.Fatal(err)
	}
	catalog, err := antigravityModels(t.Context(), env)
	if err != nil || len(catalog.Models) != 1 || agyRuns(t, counter) != 1 {
		t.Fatalf("second caller did not reuse the native check: %+v, %v", catalog, err)
	}
}
