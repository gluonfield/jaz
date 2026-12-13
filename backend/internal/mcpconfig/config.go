package mcpconfig

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	TransportStreamableHTTP = "streamable_http"
	TransportStdio          = "stdio"
	TransportSSE            = "sse"
	TransportInProcess      = "in_process"
	SourcePlugin            = "plugin"
	SourceConnection        = "connection"
)

var (
	headerNamePattern = regexp.MustCompile(`^[A-Za-z0-9!#$%&'*+\-/=?^_` + "`" + `{|}~.]+$`)
	envVarPattern     = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

type Header struct {
	Name   string `json:"name"`
	Value  string `json:"value,omitempty"`
	EnvVar string `json:"envvar,omitempty"`
}

type OAuthConfig struct {
	UseAppScopes          bool   `json:"use_app_scopes,omitempty"`
	ClientID              string `json:"client_id,omitempty"`
	PublicClientID        string `json:"-"`
	PublicClientUseBroker bool   `json:"-"`
	ClientSecretEnvVar    string `json:"client_secret_env_var,omitempty"`
	Issuer                string `json:"issuer,omitempty"`
}

type Server struct {
	PluginID          string            `json:"-"`
	PluginName        string            `json:"-"`
	PluginIcon        string            `json:"-"`
	WorkspaceID       string            `json:"workspace_id,omitempty"`
	Source            string            `json:"source,omitempty"`
	Cwd               string            `json:"cwd,omitempty"`
	ID                string            `json:"id"`
	Name              string            `json:"name"`
	Transport         string            `json:"transport"`
	URL               string            `json:"url"`
	Command           string            `json:"command,omitempty"`
	Args              []string          `json:"args,omitempty"`
	Env               map[string]string `json:"env,omitempty"`
	Enabled           bool              `json:"enabled"`
	BearerTokenEnvVar string            `json:"bearer_token_env_var,omitempty"`
	BearerToken       string            `json:"bearer_token,omitempty"`
	Headers           []Header          `json:"headers,omitempty"`
	OAuth             OAuthConfig       `json:"oauth,omitempty"`
	// Connection-backed servers reuse the account's refreshable OAuth grant.
	TokenConnectionID string         `json:"-"`
	LocalServer       *mcpsdk.Server `json:"-"`
	CreatedAt         time.Time      `json:"created_at"`
	UpdatedAt         time.Time      `json:"updated_at"`
}

func (s Server) UsesManualAuthorization() bool {
	return s.BearerToken != "" || s.BearerTokenEnvVar != "" || slices.ContainsFunc(s.Headers, func(h Header) bool {
		return strings.EqualFold(h.Name, "Authorization")
	})
}

type ServerInput struct {
	WorkspaceID       string            `json:"-"`
	Name              string            `json:"name"`
	Transport         string            `json:"transport,omitempty"`
	URL               string            `json:"url"`
	Command           string            `json:"command,omitempty"`
	Args              []string          `json:"args,omitempty"`
	Env               map[string]string `json:"env,omitempty"`
	Enabled           bool              `json:"enabled"`
	BearerTokenEnvVar string            `json:"bearer_token_env_var,omitempty"`
	BearerToken       string            `json:"bearer_token,omitempty"`
	Headers           []Header          `json:"headers,omitempty"`
	OAuth             OAuthConfig       `json:"oauth,omitempty"`
}

// Server is the server these settings describe.
func (in ServerInput) Server(id string, createdAt, updatedAt time.Time) Server {
	return Server{
		WorkspaceID:       in.WorkspaceID,
		ID:                id,
		Name:              in.Name,
		Transport:         in.Transport,
		URL:               in.URL,
		Command:           in.Command,
		Args:              in.Args,
		Env:               in.Env,
		Enabled:           in.Enabled,
		BearerTokenEnvVar: in.BearerTokenEnvVar,
		BearerToken:       in.BearerToken,
		Headers:           in.Headers,
		OAuth:             in.OAuth,
		CreatedAt:         createdAt,
		UpdatedAt:         updatedAt,
	}
}

type ServerTool struct {
	Name        string `json:"name"`
	RemoteName  string `json:"remote_name,omitempty"`
	Description string `json:"description,omitempty"`
}

type ServerStatus struct {
	Status    string       `json:"status"`
	ToolCount int          `json:"tool_count"`
	Tools     []ServerTool `json:"tools,omitempty"`
	Error     string       `json:"error,omitempty"`
	AuthURL   string       `json:"auth_url,omitempty"`
	CheckedAt time.Time    `json:"checked_at,omitempty"`
	Retryable bool         `json:"-"`
}

// Declare applies the servers a deployment declares as a JSON array of server
// inputs: each is enabled and keyed by name, so a new name adds a server and
// an existing one takes the declared settings.
func Declare(store Store, raw string) error {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var declared []ServerInput
	if err := json.Unmarshal([]byte(raw), &declared); err != nil {
		return fmt.Errorf("declared MCP servers: %w", err)
	}
	servers, err := store.ListMCPServers()
	if err != nil {
		return err
	}
	for _, input := range declared {
		input.Enabled = true
		if input, err = ValidateInput(input); err != nil {
			return fmt.Errorf("declared MCP server %q: %w", input.Name, err)
		}
		index := slices.IndexFunc(servers, func(server Server) bool { return strings.EqualFold(server.Name, input.Name) })
		if index >= 0 {
			_, err = store.UpdateMCPServer(servers[index].ID, input)
		} else {
			var created Server
			created, err = store.CreateMCPServer(input)
			servers = append(servers, created)
		}
		if err != nil {
			return fmt.Errorf("declared MCP server %q: %w", input.Name, err)
		}
	}
	return nil
}

type AuthorizeOptions struct {
	RedirectURL     string
	LoopbackAllowed bool
	ReplacePending  bool
}

type ServerReader interface {
	ListMCPServers() ([]Server, error)
}

func FindServer(reader ServerReader, id string) (Server, error) {
	servers, err := reader.ListMCPServers()
	if err != nil {
		return Server{}, err
	}
	for _, server := range servers {
		if server.ID == id {
			return server, nil
		}
	}
	return Server{}, fmt.Errorf("MCP server %q not found", id)
}

type Store interface {
	ServerReader
	LoadMCPServer(id string) (Server, error)
	CreateMCPServer(input ServerInput) (Server, error)
	UpdateMCPServer(id string, input ServerInput) (Server, error)
	DeleteMCPServer(id string) error
	SetMCPServerEnabled(id string, enabled bool) (Server, error)
}

func ValidateInput(input ServerInput) (ServerInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.URL = strings.TrimSpace(input.URL)
	input.Command = strings.TrimSpace(input.Command)
	input.Transport = strings.TrimSpace(input.Transport)
	if input.Transport == "" {
		input.Transport = TransportStreamableHTTP
		if input.Command != "" {
			input.Transport = TransportStdio
		}
	}
	input.BearerTokenEnvVar = strings.TrimSpace(input.BearerTokenEnvVar)
	input.BearerToken = strings.TrimSpace(input.BearerToken)
	input.OAuth = NormalizeOAuth(input.OAuth)
	if input.Name == "" {
		return input, errors.New("name is required")
	}
	if input.Transport == TransportStdio {
		return validateStdio(input)
	}
	if input.Transport != TransportStreamableHTTP && input.Transport != TransportSSE {
		return input, errors.New("transport must be streamable_http, sse or stdio")
	}
	if input.Command != "" || len(input.Args) != 0 || len(input.Env) != 0 {
		return input, errors.New("command, args and env require stdio transport")
	}
	if input.URL == "" {
		return input, errors.New("url is required")
	}
	parsed, err := url.Parse(input.URL)
	if err != nil {
		return input, fmt.Errorf("invalid url: %w", err)
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return input, errors.New("url must use http or https")
	}
	if parsed.Host == "" {
		return input, errors.New("url host is required")
	}
	if parsed.User != nil {
		return input, errors.New("url must not include credentials")
	}
	if parsed.Fragment != "" {
		return input, errors.New("url must not include a fragment")
	}
	input.URL = parsed.String()
	if input.BearerTokenEnvVar != "" && !envVarPattern.MatchString(input.BearerTokenEnvVar) {
		return input, fmt.Errorf("invalid bearer token env var: %s", input.BearerTokenEnvVar)
	}
	if input.OAuth.ClientSecretEnvVar != "" && input.OAuth.ClientID == "" {
		return input, errors.New("OAuth client ID is required when client secret env var is set")
	}
	if input.OAuth.ClientSecretEnvVar != "" && !envVarPattern.MatchString(input.OAuth.ClientSecretEnvVar) {
		return input, fmt.Errorf("invalid OAuth client secret env var: %s", input.OAuth.ClientSecretEnvVar)
	}
	if input.OAuth.Issuer != "" {
		issuer, err := url.Parse(input.OAuth.Issuer)
		if err != nil {
			return input, fmt.Errorf("invalid OAuth issuer: %w", err)
		}
		issuer.Scheme = strings.ToLower(issuer.Scheme)
		if issuer.Scheme != "https" || issuer.Host == "" || issuer.User != nil || issuer.RawQuery != "" || issuer.Fragment != "" {
			return input, errors.New("OAuth issuer must be an https origin or path URL")
		}
		input.OAuth.Issuer = strings.TrimRight(issuer.String(), "/")
	}
	headers, err := normalizeHeaders(input.Headers)
	if err != nil {
		return input, err
	}
	input.Headers = headers
	return input, nil
}

func validateStdio(input ServerInput) (ServerInput, error) {
	if input.Command == "" || strings.ContainsRune(input.Command, 0) {
		return input, errors.New("a command without NUL characters is required")
	}
	if input.URL != "" || input.BearerToken != "" || input.BearerTokenEnvVar != "" || len(input.Headers) != 0 || input.OAuth != (OAuthConfig{}) {
		return input, errors.New("stdio servers cannot use a URL, headers, bearer token or OAuth")
	}
	for _, arg := range input.Args {
		if strings.ContainsRune(arg, 0) {
			return input, errors.New("arguments must not contain NUL characters")
		}
	}
	for name, value := range input.Env {
		if !envVarPattern.MatchString(name) {
			return input, fmt.Errorf("invalid environment variable name: %s", name)
		}
		if strings.ContainsRune(value, 0) {
			return input, fmt.Errorf("environment variable %s must not contain NUL characters", name)
		}
	}
	return input, nil
}

func NormalizeOAuth(oauth OAuthConfig) OAuthConfig {
	oauth.ClientID = strings.TrimSpace(oauth.ClientID)
	oauth.PublicClientID = strings.TrimSpace(oauth.PublicClientID)
	oauth.ClientSecretEnvVar = strings.TrimSpace(oauth.ClientSecretEnvVar)
	oauth.Issuer = strings.TrimSpace(oauth.Issuer)
	if oauth.ClientID == "" && oauth.PublicClientID == "" && oauth.ClientSecretEnvVar == "" && oauth.Issuer == "" {
		return OAuthConfig{}
	}
	return oauth
}

func normalizeHeaders(headers []Header) ([]Header, error) {
	var out []Header
	for _, header := range headers {
		header.Name = strings.TrimSpace(header.Name)
		header.EnvVar = strings.TrimSpace(header.EnvVar)
		if header.Name == "" && header.Value == "" && header.EnvVar == "" {
			continue
		}
		if header.Name == "" {
			return nil, errors.New("header name is required")
		}
		if !headerNamePattern.MatchString(header.Name) {
			return nil, fmt.Errorf("invalid header name: %s", header.Name)
		}
		if header.EnvVar != "" {
			if header.Value != "" {
				return nil, fmt.Errorf("header %s must not set both value and envvar", header.Name)
			}
			if !envVarPattern.MatchString(header.EnvVar) {
				return nil, fmt.Errorf("invalid env var for header %s: %s", header.Name, header.EnvVar)
			}
		}
		out = append(out, header)
	}
	return out, nil
}

func ResolvedHeaders(server Server, requireEnv bool) ([]Header, error) {
	seen := map[string]int{}
	var out []Header
	add := func(name, value string) {
		name = strings.TrimSpace(name)
		if name == "" {
			return
		}
		header := Header{Name: name, Value: value}
		key := strings.ToLower(name)
		if idx, ok := seen[key]; ok {
			out[idx] = header
			return
		}
		seen[key] = len(out)
		out = append(out, header)
	}
	for _, header := range server.Headers {
		if strings.TrimSpace(header.Name) == "" {
			continue
		}
		if envVar := strings.TrimSpace(header.EnvVar); envVar != "" {
			value := os.Getenv(envVar)
			if value == "" {
				if requireEnv {
					return nil, fmt.Errorf("environment variable %s is not set", envVar)
				}
				continue
			}
			add(header.Name, value)
			continue
		}
		add(header.Name, header.Value)
	}
	if server.BearerToken != "" {
		add("Authorization", "Bearer "+server.BearerToken)
	} else if envVar := strings.TrimSpace(server.BearerTokenEnvVar); envVar != "" {
		value := os.Getenv(envVar)
		if value == "" {
			if requireEnv {
				return nil, fmt.Errorf("environment variable %s is not set", envVar)
			}
		} else {
			add("Authorization", "Bearer "+value)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out, nil
}
