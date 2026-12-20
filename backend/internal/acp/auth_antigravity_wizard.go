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
	"slices"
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
	antigravityWizardStall = 15 * time.Second
)

type antigravityWizardStep struct {
	prompt string
	answer func(screen string) string
}

func (step antigravityWizardStep) keys(frame string) string {
	if !strings.Contains(strings.ToLower(frame), step.prompt) {
		return ""
	}
	return step.answer(frame)
}

func antigravityPayAsYouGoSteps(login AntigravityCloudLogin, menu string) []antigravityWizardStep {
	if strings.Contains(menu, "Use enterprise SSO") && !strings.Contains(menu, "Use a Google Cloud project") {
		return []antigravityWizardStep{
			{prompt: "select login method", answer: antigravityMenuChoice("Continue with Google")},
			{prompt: "other plan options", answer: antigravityMenuChoice("Other plan options")},
			{prompt: "provide google cloud project", answer: login.fillProject},
			{prompt: "choose region", answer: login.confirmProject},
		}
	}
	return []antigravityWizardStep{
		{prompt: "select login method", answer: antigravityMenuChoice("Use a Google Cloud project")},
		{prompt: "google cloud sign-in method", answer: antigravityMenuChoice("Continue with Google Cloud")},
		{prompt: "select billing model", answer: antigravityMenuChoice("Pay As You Go")},
		{prompt: "provide google cloud project", answer: antigravityTypedLine(login.Project)},
		{prompt: "location", answer: antigravityTypedLine(login.Location)},
	}
}

const payAsYouGoPlan = "Gemini platform API"

// The unified picker shows billing, project and region together. Tab moves
// between editable fields. Enter submits the entire form, even on billing.
func (login AntigravityCloudLogin) fillProject(screen string) string {
	form := strings.Join(strings.Fields(screen), " ")
	if !strings.Contains(form, payAsYouGoPlan) {
		return ""
	}
	if strings.Contains(form, "● Gemini Enterprise") {
		return "\x1b[B"
	}
	if !strings.Contains(form, "● "+payAsYouGoPlan) {
		return ""
	}
	keys := "\x15" + login.Project + "\t"
	if strings.Contains(form, "Gemini Enterprise") {
		return "\t" + keys
	}
	return keys
}

func (login AntigravityCloudLogin) confirmProject(screen string) string {
	form := strings.Join(strings.Fields(screen), " ")
	billing, fields, ok := strings.Cut(form, "Provide Google Cloud Project")
	if !ok || !strings.Contains(billing, "● "+payAsYouGoPlan) {
		return ""
	}
	project, regions, ok := strings.Cut(fields, "Choose Region")
	if !ok || !slices.Contains(strings.Fields(project), login.Project) {
		return ""
	}
	region := login.Location
	switch region {
	case "global":
		region = "Global"
	case "us":
		region = "United States"
	case "eu":
		region = "Europe"
	}
	before, selected, ok := strings.Cut(regions, "● ")
	switch {
	case !ok:
		return ""
	case strings.HasPrefix(selected, region):
		return "\r"
	case strings.Contains(before, region):
		return "\x1b[D"
	case strings.Contains(selected, region):
		return "\x1b[C"
	default:
		return ""
	}
}

var antigravityMenuItem = regexp.MustCompile(`(?m)^[ \t]*(>?)[ \t]*\d+\.[ \t]+([^\n]+)`)

func antigravityMenuChoice(label string) func(string) string {
	return func(screen string) string {
		cursor, target := -1, -1
		for i, item := range antigravityMenuItem.FindAllStringSubmatch(screen, -1) {
			if item[1] != "" {
				cursor = i
			}
			name := strings.TrimSpace(item[2])
			if strings.EqualFold(name, label) || strings.HasPrefix(name, label+" ") {
				target = i
			}
		}
		switch {
		case cursor < 0 || target < 0:
			return ""
		case cursor < target:
			return "\x1b[B"
		case cursor > target:
			return "\x1b[A"
		default:
			return "\r"
		}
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
	antigravitySignInLink = regexp.MustCompile(`\x1b\]8;[^;]*;(https://accounts\.google\.com/[^\x07]+)\x07`)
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

func (s *antigravityScreen) take() (frame, page string) {
	s.mu.Lock()
	raw := string(s.raw)
	s.raw = s.raw[:0]
	s.mu.Unlock()
	if clear := strings.LastIndex(raw, "\x1b[2J"); clear >= 0 {
		raw = raw[clear:]
	}
	frame = antigravityTerminalControl.ReplaceAllStringFunc(raw, func(seq string) string {
		if strings.HasPrefix(seq, "\x1b]") || strings.HasSuffix(seq, "m") {
			return ""
		}
		return "\n"
	})
	if strings.Contains(frame, "paste the authorization code") {
		if link := antigravitySignInLink.FindStringSubmatch(raw); link != nil {
			page = link[1]
		}
	}
	return frame, page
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
	var codes <-chan string
	step, progress, page := 0, time.Now(), ""
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-screenClosed:
			return errors.New("Antigravity exited before finishing sign-in")
		case <-ticker.C:
		}
		frame, link := screen.take()
		if link != page && strings.TrimSpace(frame) != "" {
			page = link
			codes = browser(page)
		}
		if codes != nil && link != "" {
			progress = time.Now()
			select {
			case code := <-codes:
				if _, err := io.WriteString(tty, code+"\r"); err != nil {
					return fmt.Errorf("answer Antigravity sign-in: %w", err)
				}
				codes = nil
			default:
			}
		}
		if step == 0 {
			steps = antigravityPayAsYouGoSteps(login, frame)
		}
		if step == len(steps) {
			if _, err := antigravityModels(ctx, env); err == nil {
				return nil
			}
			if time.Since(progress) > time.Minute {
				return errors.New("Antigravity did not finish connecting to the project")
			}
		} else {
			current := steps[step]
			if time.Since(progress) > antigravityWizardStall {
				return fmt.Errorf("Antigravity sign-in stalled waiting for %q", current.prompt)
			}
			if keys := current.keys(frame); keys != "" {
				if _, err := io.WriteString(tty, keys); err != nil {
					return fmt.Errorf("answer Antigravity sign-in: %w", err)
				}
				if strings.HasSuffix(keys, "\r") || strings.HasSuffix(keys, "\t") {
					step++
					progress = time.Now()
					if step == len(steps) {
						InvalidateAntigravityAuthCache()
					}
				}
			}
		}
		size.Cols ^= 1
		_ = pty.Setsize(tty, &size)
	}
}
