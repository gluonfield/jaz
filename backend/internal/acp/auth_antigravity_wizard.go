package acp

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/creack/pty"
	"github.com/gluonfield/jaz/backend/internal/processenv"
)

const (
	antigravityWizardTick = 400 * time.Millisecond
	// Every wizard screen but the browser hand-off answers at once, so one that
	// lasts this long is a screen the steps do not cover.
	antigravityWizardStall = 90 * time.Second
)

type antigravityWizardStep struct {
	prompt string
	answer func(screen string) string
}

func antigravityPayAsYouGoSteps(login AntigravityCloudLogin, menu string) []antigravityWizardStep {
	project := antigravityWizardStep{prompt: "provide google cloud project", answer: antigravityTypedLine(login.Project)}
	if strings.Contains(menu, "Use enterprise SSO") && !strings.Contains(menu, "Use a Google Cloud project") {
		region := login.Location
		switch region {
		case "us":
			region = "United States"
		case "eu":
			region = "Europe"
		}
		return []antigravityWizardStep{
			{prompt: "select login method", answer: antigravityMenuChoice("Continue with Google")},
			{prompt: "select a plan", answer: antigravityMenuChoice("Gemini platform API")},
			project,
			{prompt: "choose region", answer: antigravityMenuChoice(region)},
		}
	}
	return []antigravityWizardStep{
		{prompt: "select login method", answer: antigravityMenuChoice("Use a Google Cloud project")},
		{prompt: "google cloud sign-in method", answer: antigravityMenuChoice("Continue with Google Cloud")},
		{prompt: "select billing model", answer: antigravityMenuChoice("Pay As You Go")},
		project,
		{prompt: "location", answer: antigravityTypedLine(login.Location)},
	}
}

var antigravityMenuItem = regexp.MustCompile(`(?m)^\s*(>?)\s*(\d+)\.\s+(.+)$`)

func antigravityMenuChoice(label string) func(string) string {
	return func(screen string) string {
		cursor, target := 0, 0
		for _, item := range antigravityMenuItem.FindAllStringSubmatch(screen, -1) {
			n, _ := strconv.Atoi(item[2])
			if item[1] != "" {
				cursor = n
			}
			name, _, _ := strings.Cut(strings.TrimSpace(item[3]), "  ")
			if strings.EqualFold(name, label) {
				target = n
			}
		}
		if cursor == 0 || target == 0 {
			return ""
		}
		if target < cursor {
			return strings.Repeat("\x1b[A", cursor-target) + "\r"
		}
		return strings.Repeat("\x1b[B", target-cursor) + "\r"
	}
}

// Ctrl+U first, so a value the wizard pre-filled is replaced, not extended.
func antigravityTypedLine(value string) func(string) string {
	return func(string) string { return "\x15" + value + "\r" }
}

var (
	antigravityTerminalControl = regexp.MustCompile(`\x1b\][^\x07]*\x07|\x1b\[[ -?]*[@-~]`)
	// agy wraps the sign-in URL across screen lines, but the hyperlink it draws
	// beside it carries the URL whole.
	antigravitySignInLink = regexp.MustCompile(`\x1b\]8;[^;]*;(https://[^\x07]+)\x07`)
)

type antigravityScreen struct {
	mu  sync.Mutex
	raw []byte
}

func (s *antigravityScreen) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.raw = append(s.raw, p...)
	return len(p), nil
}

func (s *antigravityScreen) take() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	raw := string(s.raw)
	s.raw = s.raw[:0]
	return raw
}

// runAntigravityWizard runs agy's sign-in wizard on a pseudo-terminal nobody
// sees and answers each step as its prompt appears. agy only redraws the cells
// that changed, so every tick resizes the terminal to make it repaint the whole
// screen for the next read.
func runAntigravityWizard(ctx context.Context, cfg AgentConfig, root string, login AntigravityCloudLogin, browser AntigravityBrowser) error {
	manager := NewManager(nil, Config{Root: root}, nil)
	defer manager.Close()
	env := manager.probeEnv(AgentAntigravity, cfg)
	executable, err := antigravityExecutable(env["PATH"])
	if err != nil {
		return err
	}
	if probeAntigravityModels(ctx, executable, env).err == nil {
		return errors.New("Antigravity is already connected. Use Disconnect in Agents settings to change the account or billing mode.")
	}
	cmd := exec.CommandContext(ctx, executable)
	cmd.Env = append(processenv.List(env), "TERM=xterm-256color")
	cmd.Dir = antigravityLoginWorkspace(root)
	if err := os.MkdirAll(cmd.Dir, 0o700); err != nil {
		return err
	}
	size := pty.Winsize{Rows: 40, Cols: 120}
	tty, err := pty.StartWithSize(cmd, &size)
	if errors.Is(err, pty.ErrUnsupported) {
		return fmt.Errorf("pay-as-you-go sign-in is not available on %s yet", runtime.GOOS)
	}
	if err != nil {
		return err
	}
	defer func() {
		_ = cmd.Process.Kill()
		_ = tty.Close()
		_ = cmd.Wait()
	}()
	var screen antigravityScreen
	screenClosed := make(chan struct{})
	go func() {
		defer close(screenClosed)
		_, _ = io.Copy(&screen, tty)
	}()

	ticker := time.NewTicker(antigravityWizardTick)
	defer ticker.Stop()
	var steps []antigravityWizardStep
	step, progress, page := 0, time.Now(), ""
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-screenClosed:
			return errors.New("Antigravity exited before finishing sign-in")
		case code := <-browser.Codes:
			if _, err := io.WriteString(tty, code+"\r"); err != nil {
				return fmt.Errorf("answer Antigravity sign-in: %w", err)
			}
			continue
		case <-ticker.C:
		}
		raw := screen.take()
		if link := antigravitySignInLink.FindStringSubmatch(raw); link != nil {
			progress = time.Now()
			if link[1] != page {
				page = link[1]
				browser.Page(page)
			}
		}
		frame := antigravityTerminalControl.ReplaceAllString(raw, "\n")
		if step == 0 {
			steps = antigravityPayAsYouGoSteps(login, frame)
		}
		if step == len(steps) {
			if _, err := antigravityModels(ctx, env); err == nil {
				return nil
			}
		} else if strings.Contains(strings.ToLower(frame), steps[step].prompt) {
			if keys := steps[step].answer(frame); keys != "" {
				if _, err := io.WriteString(tty, keys); err != nil {
					return fmt.Errorf("answer Antigravity sign-in: %w", err)
				}
				step++
				progress = time.Now()
				if step == len(steps) {
					InvalidateAntigravityAuthCache()
				}
			}
		}
		if time.Since(progress) > antigravityWizardStall {
			if step == len(steps) {
				return errors.New("Antigravity did not finish connecting to the project")
			}
			return fmt.Errorf("Antigravity sign-in stalled waiting for %q", steps[step].prompt)
		}
		size.Cols ^= 1
		_ = pty.Setsize(tty, &size)
	}
}
