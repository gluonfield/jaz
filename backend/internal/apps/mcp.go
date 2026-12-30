package apps

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/appbundle"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type AppToolArgs struct {
	Title        string              `json:"title"`
	Description  string              `json:"description,omitempty"`
	Kind         string              `json:"kind,omitempty"`
	Entry        string              `json:"entry,omitempty"`
	HTML         string              `json:"html,omitempty"`
	Markdown     string              `json:"markdown,omitempty"`
	Files        map[string]string   `json:"files,omitempty"`
	Paths        []string            `json:"paths,omitempty"`
	Capabilities []string            `json:"capabilities,omitempty"`
	AllowedTools []string            `json:"allowed_tools,omitempty"`
	Key          string              `json:"key,omitempty"`
	Save         bool                `json:"save,omitempty"`
	TargetAppID  string              `json:"target_app_id,omitempty"`
	Icon         *appbundle.IconSpec `json:"icon,omitempty"`
}

func DefaultKindAndEntry(rawKind, rawEntry string, hasHTML, hasMarkdown bool) (string, string) {
	kind := strings.ToLower(strings.TrimSpace(rawKind))
	if kind == "" {
		if hasMarkdown && !hasHTML {
			kind = appbundle.KindDocument
		} else {
			kind = appbundle.KindArtifact
		}
	}
	entry := strings.TrimSpace(rawEntry)
	if entry == "" {
		if kind == appbundle.KindDocument {
			entry = "index.md"
		} else {
			entry = "index.html"
		}
	}
	return kind, entry
}

type sessionLoader interface {
	LoadSession(ref string) (storage.Session, error)
}

func AddMCPTools(server *mcpsdk.Server, svc *Service, sessions sessionLoader, present func(string, *protocol.PresentationEvent) ([]string, error)) {
	if server == nil || svc == nil {
		return
	}
	tool := protocol.BuiltinTools()[protocol.ToolCreateArtifact]
	mcpsdk.AddTool(server, &mcpsdk.Tool{
		Name:        tool.Name,
		Title:       "Create artifact",
		Description: tool.Description,
		InputSchema: tool.InputSchema,
	}, func(ctx context.Context, req *mcpsdk.CallToolRequest, args AppToolArgs) (*mcpsdk.CallToolResult, any, error) {
		sessionID := mcpsession.SessionID(req)
		bundle, err := packToolBundle(args, sessionID, sessions)
		if err != nil {
			return nil, nil, err
		}
		target := strings.TrimSpace(args.TargetAppID)
		key, err := appbundle.ChatArtifactKey(sessionID, target, args.Key, bundle.Manifest.Title)
		if err != nil {
			return nil, nil, err
		}
		source := AppSource{
			TargetAppID: target, ThreadID: sessionID, Key: key,
			ThreadScoped: sessionID != "" && !args.Save && !bundle.HasWidget(),
		}
		app, _, err := svc.PublishBundle(ctx, bundle, source)
		if errors.Is(err, storage.ErrAppApprovalRequired) {
			return stageForApproval(ctx, svc, bundle, source)
		}
		if err != nil {
			return nil, nil, err
		}
		if present != nil && sessionID != "" {
			event := &protocol.PresentationEvent{
				Kind: protocol.PresentationApp,
				App:  &protocol.ArtifactCard{ID: app.ID, Title: app.Title, Kind: app.Kind, InLibrary: app.InLibrary},
			}
			if _, err := present(sessionID, event); err != nil {
				return nil, nil, err
			}
		}
		note := "Created a thread artifact."
		if app.InLibrary {
			note = "Saved to the user's Artifacts."
		}
		return toolResult(map[string]any{
			"note":       note,
			"in_library": app.InLibrary,
			"app_id":     app.ID,
			"title":      app.Title,
			"kind":       app.Kind,
			"visibility": app.Visibility,
		})
	})
}

func stageForApproval(ctx context.Context, svc *Service, bundle appbundle.Bundle, source AppSource) (*mcpsdk.CallToolResult, any, error) {
	draft, err := svc.StageDraft(ctx, bundle, source)
	if err != nil {
		return nil, nil, err
	}
	return toolResult(map[string]any{
		"note":          "Jaz shows a card where the user can approve the requested capabilities.",
		"draft_id":      draft.ID,
		"bundle_sha256": draft.BundleSHA256,
		"target_app_id": draft.TargetAppID,
		"title":         draft.Title,
		"kind":          draft.Kind,
		"capabilities":  draft.Capabilities,
		"allowed_tools": draft.AllowedTools,
		"expires_at":    draft.ExpiresAt,
	})
}

func toolResult(payload map[string]any) (*mcpsdk.CallToolResult, any, error) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return nil, nil, err
	}
	return &mcpsdk.CallToolResult{
		Content: []mcpsdk.Content{&mcpsdk.TextContent{Text: string(encoded)}},
	}, payload, nil
}

func packToolBundle(args AppToolArgs, sessionID string, sessions sessionLoader) (appbundle.Bundle, error) {
	var sessionDir string
	if sessionID != "" && sessions != nil {
		if sess, err := sessions.LoadSession(sessionID); err == nil && sess.RuntimeRef != nil {
			sessionDir = sess.RuntimeRef.Cwd
		}
	}

	kind, entry := DefaultKindAndEntry(
		args.Kind,
		args.Entry,
		strings.TrimSpace(args.HTML) != "",
		strings.TrimSpace(args.Markdown) != "",
	)

	rawFiles := make(map[string][]byte)
	for rel, content := range args.Files {
		rawFiles[rel] = []byte(content)
	}
	if len(args.Paths) > 0 && sessionDir == "" {
		return appbundle.Bundle{}, errors.New("paths requires an active session workspace directory")
	}
	for _, p := range args.Paths {
		cleanRel, err := appbundle.ValidatePath(strings.TrimSpace(p))
		if err != nil {
			return appbundle.Bundle{}, fmt.Errorf("invalid workspace path %q: %w", p, err)
		}
		fullPath, err := pathsafe.Resolve(sessionDir, cleanRel)
		if err != nil {
			return appbundle.Bundle{}, fmt.Errorf("workspace path %q escapes directory", p)
		}
		info, err := os.Lstat(fullPath)
		if err != nil {
			return appbundle.Bundle{}, fmt.Errorf("stat workspace file %q: %w", cleanRel, err)
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return appbundle.Bundle{}, fmt.Errorf("%w: %s", appbundle.ErrSymlinkBlocked, cleanRel)
		}
		if info.Size() > appbundle.MaxFileBytes {
			return appbundle.Bundle{}, fmt.Errorf("%w: %s", appbundle.ErrFileTooLarge, cleanRel)
		}
		data, err := os.ReadFile(filepath.Clean(fullPath))
		if err != nil {
			return appbundle.Bundle{}, fmt.Errorf("read workspace file %q: %w", cleanRel, err)
		}
		rawFiles[cleanRel] = data
	}
	if len(rawFiles) == 0 {
		inline := args.HTML
		if strings.TrimSpace(inline) == "" {
			inline = args.Markdown
		}
		if strings.TrimSpace(inline) != "" {
			rawFiles[entry] = []byte(inline)
		}
	}

	return appbundle.PackFiles(appbundle.Manifest{
		Format:       appbundle.Format,
		Title:        args.Title,
		Description:  args.Description,
		Kind:         kind,
		Entry:        entry,
		Capabilities: args.Capabilities,
		AllowedTools: args.AllowedTools,
		Icon:         args.Icon,
	}, rawFiles)
}
