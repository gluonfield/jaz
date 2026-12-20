package connections

import (
	"cmp"
	"context"
	"errors"
	"fmt"

	mcpconfig "github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/pkg/integrations"
)

type MCPConnectionAuthorizer interface {
	AuthorizeWithHook(context.Context, mcpconfig.Server, mcpconfig.AuthorizeOptions, func(context.Context) error) mcpconfig.ServerStatus
}

type MCPConnectionStore interface {
	SaveConnection(context.Context, integrations.Connection) error
}

type MCPConnectionConnector struct {
	store      MCPConnectionStore
	authorizer MCPConnectionAuthorizer
}

func NewMCPConnectionConnector(store MCPConnectionStore, authorizer MCPConnectionAuthorizer) *MCPConnectionConnector {
	return &MCPConnectionConnector{store: store, authorizer: authorizer}
}

// MCPSignIn is a plugin's sign-in to its remote server.
type MCPSignIn struct {
	PluginID string
	ServerID string
	Name     string
	URL      string
	// Install adds a plugin that Jaz doesn't have yet. Only a finished sign-in
	// runs it, before the account is linked.
	Install func(context.Context) error
}

func (c *MCPConnectionConnector) ConnectServer(ctx context.Context, signIn MCPSignIn, client mcpconfig.OAuthConfig, opts mcpconfig.AuthorizeOptions) (OAuthStart, error) {
	input, err := mcpconfig.ValidateInput(mcpconfig.ServerInput{
		Name:    signIn.Name,
		URL:     signIn.URL,
		Enabled: true,
	})
	if err != nil {
		return OAuthStart{}, err
	}
	connection := integrations.Connection{
		ID:          signIn.ServerID,
		Provider:    signIn.PluginID,
		AccountID:   input.URL,
		AccountName: cmp.Or(signIn.Name, signIn.PluginID),
	}
	server := mcpconfig.Server{
		ID:        signIn.ServerID,
		Name:      input.Name,
		Transport: mcpconfig.TransportStreamableHTTP,
		URL:       input.URL,
		Enabled:   true,
		OAuth:     client,
	}
	opts.ReplacePending = true
	status := c.authorizer.AuthorizeWithHook(ctx, server, opts, func(ctx context.Context) error {
		if signIn.Install != nil {
			if err := signIn.Install(ctx); err != nil {
				return err
			}
		}
		return c.store.SaveConnection(ctx, connection)
	})
	if status.AuthURL != "" {
		return OAuthStart{AuthURL: status.AuthURL}, nil
	}
	if status.Error != "" {
		return OAuthStart{}, errors.New(status.Error)
	}
	return OAuthStart{}, fmt.Errorf("plugin %q did not return an authorization URL", signIn.PluginID)
}
