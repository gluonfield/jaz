package acp

import (
	"strings"

	"github.com/gluonfield/jaz/backend/internal/musecli"

	"github.com/gluonfield/jaz/backend/internal/provider"
)

type Readiness struct {
	Available bool
	Reason    string
}

func ProbeReadiness(name string, cfg AgentConfig, root string, env map[string]string) Readiness {
	return ProbeReadinessWithProviders(name, cfg, root, env, nil)
}

func ProbeReadinessWithProviders(name string, cfg AgentConfig, root string, env map[string]string, providers map[string]provider.ModelProviderConfig) Readiness {
	return probeReadiness(name, cfg, root, env, providers, func() AgentAuthStatus {
		return ProbeAgentAuthWithProviders(name, cfg, root, env, providers)
	})
}

func ProbeAuthAndReadinessWithProviders(name string, cfg AgentConfig, root string, env map[string]string, providers map[string]provider.ModelProviderConfig) (AgentAuthStatus, Readiness) {
	auth := ProbeAgentAuthWithProviders(name, cfg, root, env, providers)
	return auth, probeReadiness(name, cfg, root, env, providers, func() AgentAuthStatus { return auth })
}

func AuthAndReadinessAfterDisconnect(name string, cfg AgentConfig, root string, providers map[string]provider.ModelProviderConfig) (AgentAuthStatus, Readiness) {
	if name != AgentAntigravity || cfg.ManagedAdapter == "" {
		return ProbeAuthAndReadinessWithProviders(name, cfg, root, nil, providers)
	}
	env := NewManager(nil, Config{Root: root}, nil).probeEnv(name, cfg)
	auth := agentAuthStatus(name, cfg, root, env, antigravityAuthStatus(cfg.Auth, false))
	return auth, Readiness{Reason: auth.Reason}
}

func probeReadiness(name string, cfg AgentConfig, root string, env map[string]string, providers map[string]provider.ModelProviderConfig, probeAuth func() AgentAuthStatus) Readiness {
	name = CanonicalAgentName(name)
	if cfg.Local {
		return Readiness{Reason: errRetiredLocalRuntime.Error()}
	}
	if err := validateAgentLaunch(name, cfg); err != nil {
		return Readiness{Reason: err.Error()}
	}
	if strings.TrimSpace(cfg.URL) != "" {
		return Readiness{Available: true}
	}
	if cfg.BuiltinBridge {
		auth := probeAuth()
		if !auth.Authenticated {
			return Readiness{Reason: auth.Reason}
		}
		return Readiness{Available: true}
	}
	if name == AgentMuse {
		probeEnv := NewManager(nil, Config{Root: root, Env: env}, nil).probeEnv(name, cfg)
		if _, err := musecli.Resolve(probeEnv, ""); err != nil {
			return Readiness{Reason: "Muse Code executable (muse) not found"}
		}
	}
	if strings.TrimSpace(cfg.ManagedAdapter) != "" {
		auth := probeAuth()
		if !auth.Authenticated {
			return Readiness{Reason: auth.Reason}
		}
		if name == AgentKimi {
			if err := kimiModelConfigReady(auth.AuthPath); err != nil {
				return Readiness{Reason: err.Error()}
			}
		}
		return Readiness{Available: true}
	}
	command := cfg.Command
	if strings.TrimSpace(command) == "" {
		return Readiness{Reason: "command is not configured"}
	}
	if err := executableAvailable(command); err != nil {
		return Readiness{Reason: err.Error()}
	}
	probeEnv := NewManager(nil, Config{Root: root, Env: env, Providers: providers}, nil).probeEnv(name, cfg)
	auth := probeAuth()
	switch name {
	case AgentCodex:
		if !auth.Authenticated {
			return Readiness{Reason: auth.Reason}
		}
	case AgentClaude:
		if strings.TrimSpace(probeEnv["CLAUDE_CODE_EXECUTABLE"]) == "" {
			return Readiness{Reason: "Claude Code executable (claude) not found"}
		}
		if !auth.Authenticated {
			return Readiness{Reason: auth.Reason}
		}
	case AgentKimi, AgentGrok, AgentOpenCode, AgentAntigravity, AgentMuse, AgentCopilot:
		if !auth.Authenticated {
			return Readiness{Reason: auth.Reason}
		}
	}
	return Readiness{Available: true}
}

func executableAvailable(executable string) error {
	_, err := ResolveExecutable(executable)
	return err
}
