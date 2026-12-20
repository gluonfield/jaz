package connections

import (
	"context"
	"errors"
	"fmt"

	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/pkg/integrations"
)

type ConnectStart struct {
	Type    string   `json:"type"`
	AuthURL string   `json:"auth_url,omitempty"`
	QR      *QRStart `json:"qr,omitempty"`
}

type StartOptions struct {
	OAuthRedirectURL string
	MCP              mcpconfig.AuthorizeOptions
}

type ConnectService struct {
	catalog       *Catalog
	oauth         *OAuthService
	qr            *QRService
	mcpConnection *MCPConnectionConnector
}

func NewConnectService(catalog *Catalog, oauth *OAuthService, qr *QRService, mcpConnection *MCPConnectionConnector) *ConnectService {
	return &ConnectService{catalog: catalog, oauth: oauth, qr: qr, mcpConnection: mcpConnection}
}

func (s *ConnectService) Start(ctx context.Context, pluginID string, opts StartOptions) (ConnectStart, error) {
	plugin, ok := s.catalog.Plugin(pluginID)
	if !ok {
		return ConnectStart{}, fmt.Errorf("plugin %q is not a native integration", pluginID)
	}
	authKind := plugin.PrimaryAuthKind()
	if authKind == "" {
		return ConnectStart{}, fmt.Errorf("plugin %q has no sign-in method", pluginID)
	}
	if !plugin.Available() && authKind != integrations.AuthKindSession {
		if plugin.Implementation.Reason != "" {
			return ConnectStart{}, errors.New(plugin.Implementation.Reason)
		}
		return ConnectStart{}, fmt.Errorf("plugin %q is %s", pluginID, plugin.Implementation.Status)
	}
	switch authKind {
	case integrations.AuthKindOAuth:
		if s.oauth == nil {
			return ConnectStart{}, fmt.Errorf("plugin %q does not support OAuth here", pluginID)
		}
		start, err := s.oauth.Start(ctx, pluginID, opts.OAuthRedirectURL)
		if err != nil {
			return ConnectStart{}, err
		}
		return ConnectStart{Type: "oauth", AuthURL: start.AuthURL}, nil
	case integrations.AuthKindSession:
		if s.qr == nil {
			return ConnectStart{}, fmt.Errorf("plugin %q does not support QR login here", pluginID)
		}
		if !s.qr.Available(pluginID) {
			return ConnectStart{}, fmt.Errorf("%w: %s", ErrQRProviderUnavailable, pluginID)
		}
		start, err := s.qr.Start(ctx, pluginID)
		if err != nil {
			return ConnectStart{}, err
		}
		return ConnectStart{Type: "qr", QR: &start}, nil
	default:
		return ConnectStart{}, fmt.Errorf("plugin %q uses unsupported sign-in method %q", pluginID, authKind)
	}
}

func (s *ConnectService) StartMCP(ctx context.Context, signIn MCPSignIn, opts mcpconfig.AuthorizeOptions) (ConnectStart, error) {
	if s.mcpConnection == nil {
		return ConnectStart{}, fmt.Errorf("plugin %q does not support MCP sign-in here", signIn.PluginID)
	}
	start, err := s.mcpConnection.ConnectServer(ctx, signIn, s.catalog.OAuthClientByID(signIn.PluginID), opts)
	if err != nil {
		return ConnectStart{}, err
	}
	return ConnectStart{Type: "oauth", AuthURL: start.AuthURL}, nil
}
