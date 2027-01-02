package mcp

import (
	"context"
	"net/http"
	"time"

	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/protocol/oauthcallback"
)

func (r *callbackReceiver) serveLoopback(ctx context.Context, state string) {
	address := r.loopback.Addr().String()
	server := &http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Host != address || req.Method != http.MethodGet || req.URL.Path != mcpconfig.OAuthCallbackPath {
			http.NotFound(w, req)
			return
		}
		q := req.URL.Query()
		if q.Get("state") != state || ctx.Err() != nil || !r.pending.claimCallback() {
			oauthcallback.Failed(w, http.StatusBadRequest, "Invalid or expired authorization state")
			return
		}
		_ = r.loopback.Close()
		response := mcpconfig.AuthorizationResponse{State: q.Get("state"), Code: q.Get("code"), Issuer: q.Get("iss"), Error: q.Get("error")}
		if err := r.pending.accept(req.Context(), response); err != nil {
			oauthcallback.Failed(w, http.StatusBadRequest, err.Error())
			return
		}
		oauthcallback.Connected(w)
	})}
	context.AfterFunc(ctx, func() {
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
		}
	})
	go func() {
		_ = server.Serve(r.loopback)
	}()
}
