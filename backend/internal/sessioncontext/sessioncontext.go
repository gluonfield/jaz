package sessioncontext

import (
	"context"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/protocol/prompt"
)

type sessionIDKey struct{}
type cwdKey struct{}
type clientPlatformKey struct{}
type sourceTypeKey struct{}
type verbosityKey struct{}
type workspaceIDKey struct{}

func WithWorkspaceID(ctx context.Context, workspaceID string) context.Context {
	return context.WithValue(ctx, workspaceIDKey{}, workspaceID)
}

func WorkspaceID(ctx context.Context) string {
	id, _ := ctx.Value(workspaceIDKey{}).(string)
	return id
}

type spaceIDKey struct{}

// WithSpaceID names the project a session's thread is filed in.
func WithSpaceID(ctx context.Context, spaceID string) context.Context {
	return context.WithValue(ctx, spaceIDKey{}, spaceID)
}

func SpaceID(ctx context.Context) string {
	id, _ := ctx.Value(spaceIDKey{}).(string)
	return id
}

func WithResponseVerbosity(ctx context.Context, v prompt.Verbosity) context.Context {
	return context.WithValue(ctx, verbosityKey{}, v)
}

func ResponseVerbosity(ctx context.Context) prompt.Verbosity {
	v, _ := ctx.Value(verbosityKey{}).(prompt.Verbosity)
	return v
}

func WithSourceType(ctx context.Context, sourceType string) context.Context {
	return context.WithValue(ctx, sourceTypeKey{}, sourceType)
}

func SourceType(ctx context.Context) string {
	sourceType, _ := ctx.Value(sourceTypeKey{}).(string)
	return sourceType
}

func WithSessionID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, sessionIDKey{}, id)
}

func SessionID(ctx context.Context) string {
	id, _ := ctx.Value(sessionIDKey{}).(string)
	return id
}

func WithCWD(ctx context.Context, cwd string) context.Context {
	return context.WithValue(ctx, cwdKey{}, cwd)
}

func CWD(ctx context.Context) string {
	cwd, _ := ctx.Value(cwdKey{}).(string)
	return cwd
}

func SessionBase(ctx context.Context, fallback string) (string, error) {
	base := strings.TrimSpace(fallback)
	if base == "" {
		base = "."
	}
	if cwd := strings.TrimSpace(CWD(ctx)); cwd != "" {
		base = cwd
	}
	return filepath.Abs(base)
}

func WithClientPlatform(ctx context.Context, platform string) context.Context {
	return context.WithValue(ctx, clientPlatformKey{}, platform)
}

func ClientPlatform(ctx context.Context) string {
	platform, _ := ctx.Value(clientPlatformKey{}).(string)
	if platform == "" {
		return "desktop"
	}
	return platform
}
