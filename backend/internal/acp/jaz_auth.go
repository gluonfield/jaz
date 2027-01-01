package acp

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"

	"github.com/gluonfield/jaz-harness/auth"
	"github.com/gluonfield/jaz-harness/provider/factory"
)

// The CLI remains the only writer. Borrow just the access credential again
// for each turn, even when the ACP connection outlives a login or rotation.
func (m *Manager) jazProfile(ctx context.Context, route jazRoute, cfg AgentConfig) (factory.ProfileConfig, error) {
	profile := factory.ProfileConfig{Provider: route.provider}
	root := m.cfg.Root
	switch route.agent {
	case AgentCodex:
		token, account, ok := codexAccountAccess(cfg.Auth.Path)
		if !ok || account == "" {
			return profile, errors.New("Sign in via Codex")
		}
		profile.Provider = "codex_oauth"
		profile.CodexOAuth = auth.NewCodexOAuthManager(auth.CodexOAuthConfig{})
		profile.CodexOAuth.LoadFromMemory(auth.CodexAuthFile{Tokens: &auth.CodexTokenSet{
			AccessToken: token, AccountID: account,
		}})
		if _, err := profile.CodexOAuth.Credentials(ctx); err != nil {
			return profile, errors.New("Refresh in Codex")
		}
	case AgentClaude:
		login := resolveClaudeAuth(cfg.Auth, cfg, root, m.cfg.Env)
		path := login.Config.Path
		if login.Evidence == "existing_cli" {
			path = defaultHomePath(".claude")
		}
		token, expires, _ := claudeStoredAccessToken(path)
		if login.Kind != AuthKindOAuth || login.Evidence == "env" || token == "" || expires <= time.Now().UnixMilli() {
			return profile, errors.New("Claude Code login required")
		}
		profile.APIKey = token
		profile.BearerAuth = true
	case AgentAntigravity:
		// agy owns its Google grant. The harness calls the Gemini API directly.
		profile.APIKey, _ = explicitAgentAPIKey(AgentJaz, root, m.cfg.Env)
		if profile.APIKey == "" {
			profile.APIKey = strings.TrimSpace(cfg.Env["GEMINI_API_KEY"])
		}
		if profile.APIKey == "" {
			return profile, errors.New("Add a Gemini API key in Settings → Agents (ACP) → Jaz.")
		}
	case AgentGrok:
		login := resolveGrokAuth(cfg.Auth, cfg, root, m.cfg.Env)
		if _, key, ok := login.APIKeyBinding(); ok {
			profile.APIKey = key
			break
		}
		var accounts map[string]struct {
			Key     string    `json:"key"`
			Mode    string    `json:"auth_mode"`
			Issuer  string    `json:"oidc_issuer"`
			Expires time.Time `json:"expires_at"`
		}
		raw, err := os.ReadFile(login.StoragePath)
		if err != nil || json.Unmarshal(raw, &accounts) != nil || len(accounts) != 1 {
			return profile, errors.New("Sign in via Grok")
		}
		for _, account := range accounts {
			if account.Mode != "oidc" || account.Issuer != "https://auth.x.ai" || account.Key == "" || !account.Expires.After(time.Now()) {
				return profile, errors.New("Refresh in Grok")
			}
			profile.APIKey = account.Key
		}
	default:
		return profile, errors.New("unsupported Jaz provider")
	}
	return profile, nil
}
